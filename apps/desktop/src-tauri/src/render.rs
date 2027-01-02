//! Exportação: roda o ffmpeg do sistema (placa de vídeo ou libx264), lê o progresso e permite cancelar.
//! A montagem do comando (filtros) é feita no frontend; aqui só executamos com segurança.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
pub struct RenderState {
    child: Arc<Mutex<Option<Child>>>,
    cancelled: Arc<Mutex<bool>>,
}

#[derive(serde::Serialize)]
pub struct FfmpegInfo {
    path: String,
    version: String,
    major: u32,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeInfo {
    has_video: bool,
    has_audio: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderJob {
    ffmpeg: String,
    inputs: Vec<String>,
    filter: String,
    output_args: Vec<String>,
    /// Os mesmos argumentos com o processador: usados se a placa de vídeo falhar.
    #[serde(default)]
    fallback_args: Option<Vec<String>>,
    output: String,
    /// Arquivos de mídia usados (para nunca sobrescrever um original).
    sources: Vec<String>,
    /// Legendas em ASS (opcional). O filtro usa {{ASS_FILE}} e {{FONTS_DIR}} no lugar dos caminhos.
    ass: Option<String>,
    /// A fonte das legendas é uma das do editor (preparada por `caption_font` numa pasta só dela).
    #[serde(default)]
    bundled_caption_font: bool,
}

/// Caminho dentro de um valor de filtro do ffmpeg entre aspas simples ('C\:/pasta/arquivo').
fn filter_path_value(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").replace(':', "\\:").replace('\'', "'\\\\\\''")
}

/// Pasta de fontes do sistema para o libass (no Windows o fontconfig do ffmpeg não acha as fontes).
fn fonts_dir_option() -> String {
    if cfg!(windows) {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        let fonts = Path::new(&windir).join("Fonts");
        if fonts.is_dir() {
            return format!(":fontsdir='{}'", filter_path_value(&fonts));
        }
    }
    String::new()
}

#[derive(Clone, serde::Serialize)]
struct RenderDone {
    ok: bool,
    cancelled: bool,
    error: Option<String>,
}

pub fn command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

pub fn program_or_default(path: Option<String>) -> String {
    path.filter(|p| !p.trim().is_empty()).unwrap_or_else(|| "ffmpeg".into())
}

/// ffprobe ao lado do ffmpeg escolhido (ou do PATH).
fn ffprobe_for(ffmpeg: &str) -> String {
    let path = Path::new(ffmpeg);
    if path.parent().map(|p| p.as_os_str().is_empty()).unwrap_or(true) {
        return "ffprobe".into();
    }
    let name = if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" };
    path.with_file_name(name).to_string_lossy().into_owned()
}

/// "ffmpeg version 9.0.2-..." → 9; "n7.1" → 7; "N-1234-g..." (compilação git) → recente.
fn parse_major(version_line: &str) -> u32 {
    let token = version_line.split_whitespace().nth(2).unwrap_or("");
    let digits: String = token.trim_start_matches('n').chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().unwrap_or(if token.starts_with('N') { 99 } else { 0 })
}

/// Encontra o ffmpeg (caminho escolhido ou PATH) e diz a versão.
#[tauri::command]
pub fn ffmpeg_info(path: Option<String>) -> Result<FfmpegInfo, String> {
    let program = program_or_default(path);
    let output = command(&program).args(["-hide_banner", "-version"]).output()
        .map_err(|_| if cfg!(windows) {
            "FFmpeg não encontrado. No PowerShell, rode \"winget install Gyan.FFmpeg\" e abra o editor de novo, ou escolha o ffmpeg.exe.".to_string()
        } else {
            "FFmpeg não encontrado. Instale o FFmpeg pelo gerenciador de pacotes do sistema e abra o editor de novo, ou escolha o arquivo do ffmpeg.".to_string()
        })?;
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text.lines().next().unwrap_or("").to_string();
    if !first.starts_with("ffmpeg version") {
        return Err("O arquivo escolhido não parece ser o ffmpeg.".into());
    }
    let encoders = command(&program).args(["-hide_banner", "-encoders"]).output()
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default();
    if !encoders.contains("libx264") {
        return Err("Este ffmpeg não tem o codificador libx264 (H.264). Use uma versão \"full\" ou \"essentials\".".into());
    }
    Ok(FfmpegInfo { path: program, major: parse_major(&first), version: first })
}

/// Diz se cada arquivo tem imagem e/ou som (o filtro precisa saber antes de usar [n:a]).
#[tauri::command]
pub fn probe_media(ffmpeg: String, paths: Vec<String>) -> Vec<ProbeInfo> {
    let ffprobe = ffprobe_for(&ffmpeg);
    paths.iter().map(|path| {
        let output = command(&ffprobe)
            .args(["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path])
            .output();
        match output {
            Ok(out) => {
                let info = parse_stream_types(&String::from_utf8_lossy(&out.stdout));
                // ffprobe não leu nada (erro): supõe imagem e som, como sem ffprobe.
                if !info.has_video && !info.has_audio { ProbeInfo { has_video: true, has_audio: true } } else { info }
            }
            // Sem ffprobe: supõe que há imagem e som (o ffmpeg avisa se não houver).
            Err(_) => ProbeInfo { has_video: true, has_audio: true },
        }
    }).collect()
}

/// Lê a saída do ffprobe (um tipo por linha). Alguns arquivos saem com vírgula no fim ("video,"): vale o 1º campo.
fn parse_stream_types(text: &str) -> ProbeInfo {
    let kinds: Vec<&str> = text.lines().filter_map(|line| line.split(',').next()).map(str::trim).collect();
    ProbeInfo { has_video: kinds.contains(&"video"), has_audio: kinds.contains(&"audio") }
}

/// Dados de uma mídia para o XML/EDL (tamanho já com a rotação do celular aplicada).
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaDetails {
    width: Option<u64>,
    height: Option<u64>,
    fps: Option<f64>,
    duration: Option<f64>,
    has_video: bool,
    has_audio: bool,
    channels: u64,
    sample_rate: u64,
    timecode: Option<String>,
}

/// Lê os detalhes de cada mídia com o ffprobe (None = não deu para ler).
#[tauri::command]
pub async fn media_details(ffmpeg: String, paths: Vec<String>) -> Vec<Option<MediaDetails>> {
    let ffprobe = ffprobe_for(&ffmpeg);
    paths.iter().map(|path| {
        let output = command(&ffprobe)
            .args(["-v", "error", "-show_streams", "-show_format", "-of", "json", path])
            .stdin(Stdio::null())
            .output().ok()?;
        parse_media_details(&String::from_utf8_lossy(&output.stdout))
    }).collect()
}

fn parse_media_details(json: &str) -> Option<MediaDetails> {
    let root: serde_json::Value = serde_json::from_str(json).ok()?;
    let streams = root["streams"].as_array()?;
    let number = |value: &serde_json::Value| value.as_f64().or_else(|| value.as_str()?.parse().ok());
    let rate = |value: &serde_json::Value| {
        let (a, b) = value.as_str()?.split_once('/')?;
        let (a, b) = (a.parse::<f64>().ok()?, b.parse::<f64>().ok()?);
        if a > 0.0 && b > 0.0 { Some(a / b) } else { None }
    };
    // Capa de música (attached_pic) não é imagem de verdade.
    let video = streams.iter().find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1);
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");
    if video.is_none() && audio.is_none() { return None; }
    let (mut width, mut height) = (video.and_then(|v| v["width"].as_u64()), video.and_then(|v| v["height"].as_u64()));
    let rotation = video.and_then(|v| v["side_data_list"].as_array()?.iter().find_map(|d| number(&d["rotation"])).or_else(|| number(&v["tags"]["rotate"]))).unwrap_or(0.0);
    if (rotation.abs() / 90.0).round() as i64 % 2 == 1 { std::mem::swap(&mut width, &mut height); }
    let timecode = streams.iter().map(|s| &s["tags"]["timecode"]).chain(std::iter::once(&root["format"]["tags"]["timecode"])).find_map(|t| t.as_str()).map(String::from);
    Some(MediaDetails {
        width, height,
        fps: video.and_then(|v| rate(&v["avg_frame_rate"]).or_else(|| rate(&v["r_frame_rate"]))),
        duration: number(&root["format"]["duration"]),
        has_video: video.is_some(), has_audio: audio.is_some(),
        channels: audio.and_then(|a| a["channels"].as_u64()).unwrap_or(0),
        sample_rate: audio.and_then(|a| number(&a["sample_rate"])).unwrap_or(0.0) as u64,
        timecode,
    })
}

fn same_file(a: &str, b: &str) -> bool {
    let canon = |p: &str| std::fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p));
    canon(a).to_string_lossy().to_lowercase() == canon(b).to_string_lossy().to_lowercase()
}

/// O grafo de filtros (e as legendas) em arquivos temporários: a linha de comando do Windows tem limite de tamanho.
fn write_job_files(job: &RenderJob) -> Result<(PathBuf, PathBuf), String> {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let filter_path = std::env::temp_dir().join(format!("sve-filter-{}-{stamp}.txt", std::process::id()));
    let ass_path = std::env::temp_dir().join(format!("sve-captions-{}-{stamp}.ass", std::process::id()));
    let mut filter = job.filter.clone();
    if let Some(ass) = &job.ass {
        std::fs::write(&ass_path, ass).map_err(|e| format!("Não foi possível preparar as legendas: {e}"))?;
        filter = filter.replace("{{ASS_FILE}}", &filter_path_value(&ass_path)).replace("{{FONTS_DIR}}", &if job.bundled_caption_font {
            format!(":fontsdir='{}'", filter_path_value(&crate::fonts::caption_font_dir()?))
        } else { fonts_dir_option() });
    }
    std::fs::write(&filter_path, &filter).map_err(|e| format!("Não foi possível preparar a exportação: {e}"))?;
    Ok((filter_path, ass_path))
}

/// Um quadro do vídeo pronto em JPEG (base64), no instante `seconds` do trabalho. Só grava os temporários.
#[tauri::command(async)]
pub fn render_frame(job: RenderJob, seconds: f64) -> Result<String, String> {
    let info = ffmpeg_info(Some(job.ffmpeg.clone()))?;
    let (filter_path, ass_path) = write_job_files(&job)?;
    let output = command(&info.path).args(["-hide_banner", "-loglevel", "error", "-nostdin"]).args(&job.inputs)
        .args([if info.major >= 7 { "-/filter_complex" } else { "-filter_complex_script" }, &filter_path.to_string_lossy()])
        .args(["-map", "[vout]", "-ss", &format!("{:.3}", seconds.max(0.0)), "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "-"])
        .stdin(Stdio::null()).output();
    let _ = std::fs::remove_file(&filter_path);
    let _ = std::fs::remove_file(&ass_path);
    let output = output.map_err(|e| format!("Não foi possível iniciar o ffmpeg: {e}"))?;
    if !output.status.success() || output.stdout.len() < 100 {
        return Err(format!("Não foi possível desenhar o quadro. {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(base64(&output.stdout))
}

/// Começa a exportação. Emite "render-progress" (segundos já gravados) e, no fim, "render-done".
#[tauri::command]
pub fn start_render(app: tauri::AppHandle, state: State<RenderState>, job: RenderJob) -> Result<(), String> {
    if state.child.lock().unwrap().is_some() {
        return Err("Já existe uma exportação em andamento.".into());
    }
    if job.sources.iter().any(|source| same_file(source, &job.output)) {
        return Err("O arquivo de saída não pode ser uma das mídias do projeto.".into());
    }
    let info = ffmpeg_info(Some(job.ffmpeg.clone()))?;

    let (filter_path, ass_path) = write_job_files(&job)?;
    let filter_arg = filter_path.to_string_lossy().into_owned();

    let (output, first_args, fallback) = (job.output.clone(), job.output_args.clone(), job.fallback_args.clone());
    let build = move |output_args: &[String]| {
        let mut cmd = command(&info.path);
        cmd.args(["-hide_banner", "-y", "-nostdin", "-progress", "pipe:1", "-nostats"]);
        cmd.args(&job.inputs);
        cmd.args([if info.major >= 7 { "-/filter_complex" } else { "-filter_complex_script" }, &filter_arg]);
        cmd.args(output_args).arg(&job.output);
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
        cmd
    };

    *state.cancelled.lock().unwrap() = false;
    let child = build(&first_args).spawn().map_err(|e| format!("Não foi possível iniciar o ffmpeg: {e}"))?;
    *state.child.lock().unwrap() = Some(child);

    let child_slot = state.child.clone();
    let cancelled = state.cancelled.clone();
    std::thread::spawn(move || {
        let progress = |seconds: f64| { let _ = app.emit("render-progress", seconds); };
        let (mut ok, mut log) = follow(&child_slot, progress);
        // A placa falhou (driver, memória, limite de sessões): recomeça inteiro no processador.
        if let Some(args) = fallback.filter(|_| !ok) {
            let restarted = {
                let mut slot = child_slot.lock().unwrap();
                // Com a trava na mão: um cancelamento ou já marcou a bandeira ou vai achar o processo novo.
                if *cancelled.lock().unwrap() { false } else { match build(&args).spawn() { Ok(child) => { *slot = Some(child); true } Err(_) => false } }
            };
            if restarted {
                let _ = app.emit("render-fallback", ());
                (ok, log) = follow(&child_slot, progress);
            }
        }
        let _ = std::fs::remove_file(&filter_path);
        let _ = std::fs::remove_file(&ass_path);
        let was_cancelled = *cancelled.lock().unwrap();
        let ok = ok && !was_cancelled;
        if !ok { let _ = std::fs::remove_file(&output); }
        let error = (!ok && !was_cancelled).then_some(log);
        let _ = app.emit("render-done", RenderDone { ok, cancelled: was_cancelled, error });
    });
    Ok(())
}

/// Acompanha o ffmpeg da vaga até acabar. Devolve se deu certo e as últimas linhas do que ele disse.
fn follow(slot: &Mutex<Option<Child>>, progress: impl Fn(f64)) -> (bool, String) {
    let Some((stdout, stderr)) = slot.lock().unwrap().as_mut().and_then(|child| Some((child.stdout.take()?, child.stderr.take()?))) else { return (false, String::new()) };
    let log = std::thread::spawn(move || {
        let mut lines = VecDeque::<String>::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            lines.push_back(line);
            if lines.len() > 8 { lines.pop_front(); }
        }
        Vec::from(lines).join("\n")
    });
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|value| value.trim().parse::<i64>().ok()) { progress(us.max(0) as f64 / 1_000_000.0); }
    }
    let log = log.join().unwrap_or_default();
    // Espera o processo sem segurar a trava (o cancelar precisa dela para matar o ffmpeg).
    loop {
        let mut slot = slot.lock().unwrap();
        match slot.as_mut().map(|child| child.try_wait()) {
            Some(Ok(Some(status))) => { slot.take(); return (status.success(), log); }
            Some(Ok(None)) => { drop(slot); std::thread::sleep(std::time::Duration::from_millis(50)); }
            _ => { slot.take(); return (false, log); }
        }
    }
}

#[derive(serde::Deserialize)]
pub struct EncoderCandidate {
    id: String,
    args: Vec<String>,
}

/// O primeiro codificador que grava mesmo alguns quadros no tamanho pedido (None = nenhum: fica o processador).
#[tauri::command(async)]
pub fn pick_encoder(ffmpeg: String, candidates: Vec<EncoderCandidate>, width: u32, height: u32, fps: u32) -> Option<String> {
    let source = format!("color=c=gray:s={width}x{height}:r={fps}:d=0.2");
    candidates.into_iter().find(|candidate| {
        command(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", &source])
            .args(&candidate.args).args(["-f", "null", "-"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
    }).map(|candidate| candidate.id)
}

/// Cancela a exportação em andamento (o arquivo incompleto é apagado).
#[tauri::command]
pub fn cancel_render(state: State<RenderState>) {
    *state.cancelled.lock().unwrap() = true;
    if let Some(child) = state.child.lock().unwrap().as_mut() {
        let _ = child.kill();
    }
}

pub fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= chunk.len() { out.push(TABLE[(n >> (18 - 6 * i) & 63) as usize] as char); } else { out.push('='); }
        }
    }
    out
}

/// Miniatura de um projeto: um quadro da mídia (até 320 px), em JPEG como data URL.
/// Só lê a mídia; nada é gravado em disco.
#[tauri::command(async)]
pub fn media_thumbnail(ffmpeg: Option<String>, path: String, seconds: f64) -> Result<String, String> {
    if !Path::new(&path).is_file() {
        return Err("Mídia não encontrada.".into());
    }
    let program = program_or_default(ffmpeg);
    let mut cmd = command(&program);
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    if seconds > 0.0 {
        cmd.args(["-ss", &format!("{seconds:.3}")]);
    }
    let output = cmd
        .args(["-i", &path, "-frames:v", "1", "-vf", "scale=320:320:force_original_aspect_ratio=decrease",
            "-c:v", "mjpeg", "-q:v", "6", "-f", "image2pipe", "-"])
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "ffmpeg não encontrado.".to_string())?;
    if !output.status.success() || output.stdout.len() < 100 {
        return Err("Não foi possível gerar a miniatura.".into());
    }
    Ok(format!("data:image/jpeg;base64,{}", base64(&output.stdout)))
}

/// Um quadro da mídia em PNG (cores exatas, até 480 px), para escolher a cor do chroma key.
#[tauri::command]
pub async fn media_frame(ffmpeg: Option<String>, path: String, seconds: f64) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !Path::new(&path).is_file() { return Err("Mídia não encontrada.".to_string()); }
        let program = program_or_default(ffmpeg);
        let mut cmd = command(&program);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        if seconds > 0.0 { cmd.args(["-ss", &format!("{seconds:.3}")]); }
        let output = cmd
            .args(["-i", &path, "-frames:v", "1", "-vf", "scale=480:480:force_original_aspect_ratio=decrease",
                "-c:v", "png", "-f", "image2pipe", "-"])
            .stderr(Stdio::null())
            .output()
            .map_err(|_| "ffmpeg não encontrado.".to_string())?;
        if !output.status.success() || output.stdout.len() < 60 { return Err("Não foi possível ler um quadro da mídia.".into()); }
        Ok(format!("data:image/png;base64,{}", base64(&output.stdout)))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    #[test]
    fn stream_types_ignore_trailing_commas() {
        let info = super::parse_stream_types("video,\r\naudio\r\n");
        assert!(info.has_video && info.has_audio);
        let audio_only = super::parse_stream_types("audio\n");
        assert!(!audio_only.has_video && audio_only.has_audio);
    }

    #[test]
    fn media_details_apply_rotation_and_skip_cover_art() {
        let phone = r#"{"streams":[{"codec_type":"video","width":1920,"height":1080,"avg_frame_rate":"30000/1001","side_data_list":[{"rotation":-90}],"tags":{"timecode":"01:00:00:00"}},{"codec_type":"audio","channels":2,"sample_rate":"48000"}],"format":{"duration":"3.5"}}"#;
        let d = super::parse_media_details(phone).unwrap();
        assert_eq!((d.width, d.height, d.duration, d.channels, d.sample_rate), (Some(1080), Some(1920), Some(3.5), 2, 48000));
        assert!((d.fps.unwrap() - 29.97).abs() < 0.001);
        assert_eq!(d.timecode.as_deref(), Some("01:00:00:00"));
        let song = r#"{"streams":[{"codec_type":"audio","channels":1,"sample_rate":"44100"},{"codec_type":"video","width":500,"height":500,"disposition":{"attached_pic":1}}],"format":{"duration":"10"}}"#;
        assert!(!super::parse_media_details(song).unwrap().has_video);
        assert!(super::parse_media_details("{}").is_none());
    }

    #[test]
    fn filter_paths_escape_colon_and_apostrophe() {
        // O apóstrofo é lido duas vezes pelo ffmpeg (grafo e opção).
        assert_eq!(super::filter_path_value(std::path::Path::new("C:\\it's\\a.ass")), r"C\:/it'\\\''s/a.ass");
    }

    #[test]
    fn base64_matches_rfc4648() {
        assert_eq!(super::base64(b""), "");
        assert_eq!(super::base64(b"f"), "Zg==");
        assert_eq!(super::base64(b"fo"), "Zm8=");
        assert_eq!(super::base64(b"foo"), "Zm9v");
        assert_eq!(super::base64(b"foobar"), "Zm9vYmFy");
    }
}
