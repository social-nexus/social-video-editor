//! Vídeo de referência para o Assistente: o quanto a imagem muda a cada quadro (para achar os cortes) e imagens pequenas.
//! Só lê o arquivo; nada entra no projeto nem é gravado em disco.
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{atomic::{AtomicUsize, Ordering}, Mutex};
use std::time::{Duration, Instant};

use crate::render::{base64, program_or_default};

/// Vídeo pesado demais: para aqui e devolve o que já leu (os agentes desistem de uma resposta em 60 s).
const SCAN_LIMIT: Duration = Duration::from_secs(20);
const FRAMES_LIMIT: Duration = Duration::from_secs(20);
/// Imagens tiradas ao mesmo tempo.
const WORKERS: usize = 4;

/// Em prioridade baixa: o editor continua solto enquanto o ffmpeg lê.
fn command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = crate::render::command(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    cmd
}

/// Linhas do filtro `metadata=print`: [segundo, mudança em relação ao ritmo (corte), mudança total] por quadro.
fn parse_scores(lines: impl Iterator<Item = String>, start: f64, mut go_on: impl FnMut() -> bool) -> Vec<[f64; 3]> {
    let mut frames: Vec<[f64; 3]> = Vec::new();
    for line in lines {
        if let Some((_, time)) = line.split_once("pts_time:") {
            if !go_on() { break; }
            if let Ok(time) = time.trim().parse::<f64>() { frames.push([start + time, 0.0, 0.0]); }
        } else if let (Some((name, value)), Some(frame)) = (line.split_once('='), frames.last_mut()) {
            let value = value.trim().parse::<f64>().unwrap_or(0.0);
            match name { "lavfi.scd.score" => frame[1] = value, "lavfi.scd.mafd" => frame[2] = value, _ => {} }
        }
    }
    frames
}

/// Mudança de cada quadro do trecho. Pode acabar antes do fim pedido se o vídeo for muito pesado.
#[tauri::command(async)]
pub fn reference_scan(ffmpeg: Option<String>, path: String, start: f64, length: f64) -> Result<Vec<[f64; 3]>, String> {
    if !Path::new(&path).is_file() { return Err("Vídeo de referência não encontrado.".into()); }
    let start = start.max(0.0);
    let mut child = command(&program_or_default(ffmpeg))
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", &format!("{start:.3}"), "-t", &format!("{:.3}", length.max(0.1)), "-i", &path,
            "-map", "0:V:0", "-vf", "scale=320:-2:flags=fast_bilinear,scdet=t=100,metadata=print:file=-", "-f", "null", "-"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|_| "ffmpeg não encontrado.".to_string())?;
    let stdout = child.stdout.take().ok_or("ffmpeg sem saída.")?;
    let began = Instant::now();
    let frames = parse_scores(BufReader::new(stdout).lines().map_while(Result::ok), start, || began.elapsed() < SCAN_LIMIT);
    let _ = child.kill();
    let _ = child.wait();
    if frames.is_empty() { Err("Não consegui ler a imagem desse vídeo neste trecho.".into()) } else { Ok(frames) }
}

fn frame(ffmpeg: &str, path: &str, seconds: f64, side: u32) -> String {
    command(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", &format!("{:.3}", seconds.max(0.0)), "-i", path, "-map", "0:V:0", "-frames:v", "1",
            "-vf", &format!("scale='if(gt(iw,ih),-2,{side})':'if(gt(iw,ih),{side},-2)'"), "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "-"])
        .stdin(Stdio::null()).stderr(Stdio::null()).output().ok()
        .filter(|output| output.stdout.len() > 100).map(|output| base64(&output.stdout)).unwrap_or_default()
}

/// Uma imagem (JPEG em base64) por instante, na ordem pedida, com `side` pontos no lado menor.
/// Vazio = não há quadro ali, ou o tempo acabou antes.
#[tauri::command(async)]
pub fn reference_frames(ffmpeg: Option<String>, path: String, times: Vec<f64>, side: u32) -> Result<Vec<String>, String> {
    if !Path::new(&path).is_file() { return Err("Vídeo de referência não encontrado.".into()); }
    if times.len() > 200 { return Err("Imagens demais de uma vez.".into()); }
    let (program, side) = (program_or_default(ffmpeg), side.clamp(64, 1080) / 2 * 2);
    let (images, next, began) = (Mutex::new(vec![String::new(); times.len()]), AtomicUsize::new(0), Instant::now());
    std::thread::scope(|scope| for _ in 0..WORKERS {
        scope.spawn(|| while began.elapsed() < FRAMES_LIMIT {
            let index = next.fetch_add(1, Ordering::Relaxed);
            let Some(time) = times.get(index) else { break };
            let image = frame(&program, &path, *time, side);
            images.lock().unwrap()[index] = image;
        });
    });
    Ok(images.into_inner().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_change_of_each_frame() {
        let text = "frame:0    pts:0       pts_time:0\nlavfi.scd.mafd=0.000\nlavfi.scd.score=0.000\nframe:1    pts:512     pts_time:0.5\nlavfi.scd.mafd=31.5\nlavfi.scd.score=30.25\nlavfi.scd.time=0.5\n";
        let lines = || text.lines().map(String::from);
        assert_eq!(parse_scores(lines(), 10.0, || true), vec![[10.0, 0.0, 0.0], [10.5, 30.25, 31.5]]);
        // Tempo esgotado: fica o que já foi lido.
        let mut left = 1;
        assert_eq!(parse_scores(lines(), 0.0, || { left -= 1; left >= 0 }).len(), 1);
    }
}
