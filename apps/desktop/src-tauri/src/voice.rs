//! Melhorar voz: faz uma cópia do som da mídia com menos ruído, voz mais clara e volume parelho.
//! A cópia fica na pasta do app (a mídia original só é lida) e serve para a prévia e para a exportação.
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{Emitter, Manager};

use crate::loudness::levels;
use crate::render::{command, program_or_default};

/// Muda quando os filtros mudam: as cópias antigas deixam de valer.
const VERSION: u32 = 1;
/// Trecho de ruído posto antes do som para o filtro aprender (s).
const LEARN: f64 = 1.2;
/// O afftdn entrega o som com este atraso (s).
const DENOISE_DELAY: f64 = 0.025;
/// Volume final, em LUFS (voz de vídeo para redes).
const TARGET: f64 = -16.0;
const LOWCUT: &str = "highpass=f=80";

struct Strength { noise: f64, clarity: f64, ratio: f64 }

fn strength(level: &str) -> Option<Strength> {
    Some(match level {
        "light" => Strength { noise: 10.0, clarity: 1.5, ratio: 2.0 },
        "medium" => Strength { noise: 20.0, clarity: 2.5, ratio: 3.0 },
        "strong" => Strength { noise: 32.0, clarity: 3.5, ratio: 4.0 },
        _ => return None,
    })
}

#[derive(Debug, PartialEq)]
struct Analysis {
    /// Ganho que deixa a voz em -20 dB antes dos filtros.
    gain: f64,
    /// Ruído de fundo depois do ganho e onde ouvir só ele (início e duração, em s). None = gravação já limpa, ou sem pausa para aprender.
    noise: Option<(f64, f64, f64)>,
}

/// Acha a voz e o ruído nas medidas de 10 ms (meios decibéis abaixo do máximo). None = não há som.
fn analyze(levels: &[u8]) -> Option<Analysis> {
    // Silêncio digital (arquivo editado) não é ruído de fundo nem voz.
    let mut heard: Vec<u8> = levels.iter().copied().filter(|v| *v < 170).collect();
    if heard.is_empty() { return None; }
    heard.sort_unstable();
    let db = |v: f64| -v / 2.0;
    let voice = db(heard[heard.len() / 10] as f64);
    let gain = (-20.0 - voice).clamp(-20.0, 30.0);
    let floor = db(heard[heard.len() * 9 / 10] as f64);
    // Trecho mais quieto: 0,5 s seguidos; se não houver, 0,25 s.
    let mut noise = None;
    for window in [50usize, 25] {
        let best = levels.windows(window).enumerate().filter(|(_, part)| part.iter().all(|v| *v < 170))
            .map(|(at, part)| (*part.iter().min().unwrap(), at)).max_by_key(|(loudest, at)| (*loudest, std::cmp::Reverse(*at)));
        if let Some((loudest, at)) = best {
            // Precisa estar bem abaixo da voz: aprender com fala apagaria a própria voz.
            if db(loudest as f64) < voice - 10.0 { noise = Some((at as f64 / 100.0, window as f64 / 100.0)); break; }
        }
    }
    let noise = noise.filter(|_| floor + gain > -75.0).map(|(at, length)| (floor + gain, at, length));
    Some(Analysis { gain, noise })
}

/// Entradas e filtros da primeira passada. O volume final é medido no fim (ebur128).
fn first_pass(path: &str, found: &Analysis, set: &Strength) -> (Vec<String>, String) {
    let mut inputs = vec!["-i".to_string(), path.to_string()];
    let format = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono|stereo";
    let prepare = format!("{format},volume={:.1}dB,{LOWCUT}", found.gain);
    let mut graph = format!("[0:a:0]aresample=async=1:first_pts=0,{prepare}");
    if let Some((floor, at, length)) = found.noise {
        inputs.extend(["-ss".into(), format!("{at:.2}"), "-t".into(), format!("{length:.2}"), "-i".into(), path.to_string()]);
        let nf = (floor + 4.5).clamp(-80.0, -20.0);
        // O fim ganha o tempo que o filtro atrasa, para a cópia não acabar antes.
        graph = format!("{graph},apad=pad_dur={DENOISE_DELAY}[voice];[1:a:0]{prepare},asetpts=N/SR/TB,aloop=loop=-1:size={size},atrim=duration={LEARN},asetpts=N/SR/TB[noise];\
            [noise][voice]concat=n=2:v=0:a=1,asendcmd=c='0.05 afftdn sn start; {stop:.2} afftdn sn stop',\
            afftdn=nr={nr}:nf={nf:.1}:rf=-80,atrim=start={start},asetpts=N/SR/TB",
            size = (length * 48000.0 * 0.9) as u64, stop = LEARN - 0.1, nr = set.noise, start = LEARN + DENOISE_DELAY);
    }
    let c = set.clarity;
    // Menos "caixa" (250 Hz), mais presença (3,5 kHz) e ar (9 kHz); o compressor aproxima as partes baixas das altas.
    graph += &format!(",equalizer=f=250:t=q:w=1:g=-{:.1},equalizer=f=3500:t=q:w=0.9:g={c:.1},highshelf=f=9000:g={:.1},deesser=i=0.2,\
        acompressor=threshold=-24dB:ratio={}:attack=8:release=160:knee=6,ebur128=framelog=quiet[out]", c * 0.8, c * 0.5, set.ratio);
    (inputs, graph)
}

/// Volume integrado do resumo do ebur128 ("I: -23.4 LUFS").
fn integrated(log: &str) -> Option<f64> {
    log.lines().rev().find_map(|line| line.trim().strip_prefix("I:")?.trim().strip_suffix("LUFS")?.trim().parse().ok())
}

/// Nome estável para (mídia, data, tamanho, força, versão): FNV-1a de 64 bits.
fn file_name(path: &str, level: &str) -> Option<String> {
    strength(level)?;
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    let key = format!("{path}|{}|{modified}|{level}|{VERSION}", metadata.len());
    let hash = key.bytes().fold(0xcbf29ce484222325u64, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x100000001b3));
    Some(format!("{hash:016x}.flac"))
}

fn voice_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("Pasta do app indisponível: {e}"))?.join("voices");
    fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível criar a pasta das vozes: {e}"))?;
    Ok(dir)
}

fn make(ffmpeg: &str, path: &str, level: &str, target: &Path, progress: impl Fn(f64)) -> Result<(), String> {
    let set = strength(level).ok_or("Força desconhecida.")?;
    let measured = levels(ffmpeg, path, LOWCUT)?;
    let found = analyze(&measured).ok_or("Esta mídia não tem som.")?;
    let duration = measured.len() as f64 / 100.0;
    let (inputs, graph) = first_pass(path, &found, &set);
    let draft = target.with_extension("draft.flac");
    let part = target.with_extension("part.flac");
    let result = (|| {
        let mut child = command(ffmpeg).args(["-hide_banner", "-nostdin", "-y", "-nostats", "-progress", "pipe:1"]).args(&inputs)
            .args(["-filter_complex", &graph, "-map", "[out]", "-c:a", "flac", "-sample_fmt", "s32", "-compression_level", "0"]).arg(&draft)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().map_err(|_| "ffmpeg não encontrado.".to_string())?;
        let mut stderr = child.stderr.take().ok_or("ffmpeg sem saída.")?;
        let log = std::thread::spawn(move || { let mut bytes = Vec::new(); let _ = stderr.read_to_end(&mut bytes); String::from_utf8_lossy(&bytes).into_owned() });
        for line in BufReader::new(child.stdout.take().ok_or("ffmpeg sem saída.")?).lines().map_while(Result::ok) {
            if let Some(done) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) { progress((done / 1e6 / duration.max(0.1)).clamp(0.0, 1.0)); }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let log = log.join().unwrap_or_default();
        if !status.success() { return Err(format!("O ffmpeg não conseguiu melhorar a voz: {}", log.lines().last().unwrap_or(""))); }
        // Segunda passada: volume no ponto certo e picos contidos.
        let gain = integrated(&log).filter(|v| *v > -60.0).map_or(0.0, |v| (TARGET - v).clamp(-20.0, 30.0));
        let filter = format!("volume={gain:.2}dB,alimiter=limit=0.84:attack=5:release=60:level=false:latency=true");
        let output = command(ffmpeg).args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"]).arg(&draft)
            .args(["-af", &filter, "-c:a", "flac", "-sample_fmt", "s16"]).arg(&part).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
        if !output.status.success() { return Err(format!("O ffmpeg não conseguiu ajustar o volume: {}", String::from_utf8_lossy(&output.stderr).lines().last().unwrap_or(""))); }
        fs::rename(&part, target).map_err(|e| format!("Não foi possível guardar a voz melhorada: {e}"))
    })();
    let _ = fs::remove_file(&draft);
    let _ = fs::remove_file(&part);
    result
}

/// Cópia melhorada já pronta de cada (mídia, força); None = ainda não existe.
#[tauri::command(async)]
pub fn voice_files(app: tauri::AppHandle, items: Vec<(String, String)>) -> Result<Vec<Option<String>>, String> {
    let dir = voice_dir(&app)?;
    Ok(items.iter().map(|(path, level)| {
        let file = dir.join(file_name(path, level)?);
        file.is_file().then(|| file.to_string_lossy().into_owned())
    }).collect())
}

/// Cria (ou reaproveita) a cópia melhorada do som inteiro da mídia.
#[tauri::command(async)]
pub fn voice_make(app: tauri::AppHandle, ffmpeg: Option<String>, path: String, level: String) -> Result<String, String> {
    let target = voice_dir(&app)?.join(file_name(&path, &level).ok_or("Mídia não encontrada.")?);
    if !target.is_file() {
        make(&program_or_default(ffmpeg), &path, &level, &target, |done| { let _ = app.emit("voice-progress", done); })?;
    }
    Ok(target.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn learns_noise_only_from_pauses_well_below_the_voice() {
        // 3 s de voz (-30 dB) e 1 s de ruído (-50 dB).
        let mut take = vec![60u8; 300];
        take.extend(vec![100u8; 100]);
        assert_eq!(analyze(&take).unwrap(), Analysis { gain: 10.0, noise: Some((-40.0, 3.0, 0.5)) });
        // Sem pausa (música, fala corrida): não mexe no ruído.
        assert_eq!(analyze(&[60u8; 400]).unwrap().noise, None);
        // Silêncio digital não ensina nada, e só silêncio não é som.
        let mut edited = vec![60u8; 300];
        edited.extend(vec![180u8; 100]);
        assert_eq!(analyze(&edited).unwrap().noise, None);
        assert!(analyze(&[180u8; 50]).is_none());
    }

    #[test]
    fn reads_the_final_loudness_from_the_log() {
        assert_eq!(integrated("Integrated loudness:\n    I:         -23.4 LUFS\n    Threshold: -33.8 LUFS\n"), Some(-23.4));
        assert_eq!(integrated("nada"), None);
    }

    /// Com um ffmpeg de verdade: SVE_VOICE_IN=arquivo SVE_VOICE_OUT=pasta cargo test real_voice -- --ignored
    #[test]
    #[ignore]
    fn real_voice() {
        let (input, out) = (std::env::var("SVE_VOICE_IN").unwrap(), std::env::var("SVE_VOICE_OUT").unwrap());
        for level in ["light", "medium", "strong"] {
            let started = std::time::Instant::now();
            make("ffmpeg", &input, level, &Path::new(&out).join(format!("voz-{level}.flac")), |_| ()).unwrap();
            println!("{level}: {:?}", started.elapsed());
        }
    }
}
