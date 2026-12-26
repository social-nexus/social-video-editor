//! Remoção de fundo com IA: o ffmpeg entrega os quadros, a interface roda o modelo e os recortes prontos
//! ficam na pasta do app (nunca ao lado da mídia, que não é alterada).
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

use crate::render::command;

/// Lado do quadro que o modelo recebe (igual ao MATTE_SIDE do matteCore.ts).
const SIDE: usize = 1024;

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MatteInfo {
    id: String,
    path: String,
    start: f64,
    fps: f64,
    frames: u64,
    still: bool,
    width: u64,
    height: u64,
    #[serde(default)]
    file: String,
    #[serde(default)]
    filled: String,
    /// Tamanho e data da mídia analisada: se ela mudar, o recorte não vale mais.
    size: u64,
    modified_ms: u64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatteJob {
    ffmpeg: String,
    path: String,
    first: u64,
    frames: u64,
    fps: f64,
    still: bool,
    width: u64,
    height: u64,
}

struct Running {
    child: Child,
    stdout: Arc<Mutex<ChildStdout>>,
    raw: BufWriter<File>,
    filled: BufWriter<File>,
    info: MatteInfo,
    dir: PathBuf,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct MatteState(Mutex<Option<Running>>);

fn matte_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("Pasta do app indisponível: {e}"))?.join("mattes");
    fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível criar a pasta dos recortes: {e}"))?;
    Ok(dir)
}

fn stamp(path: &str) -> Option<(u64, u64)> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((metadata.len(), modified))
}

fn files(dir: &Path, info: &MatteInfo) -> (PathBuf, PathBuf) {
    let ext = if info.still { "jpg" } else { "mjpeg" };
    (dir.join(format!("{}.{ext}", info.id)), dir.join(format!("{}-filled.{ext}", info.id)))
}

/// Recortes prontos cuja mídia continua igual, do mais novo para o mais antigo.
fn list(dir: &Path) -> Vec<MatteInfo> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut found: Vec<MatteInfo> = entries.filter_map(|entry| {
        let path = entry.ok()?.path();
        if path.extension()?.to_str()? != "json" { return None; }
        let mut info: MatteInfo = serde_json::from_str(&fs::read_to_string(&path).ok()?).ok()?;
        if path.file_stem()?.to_str()? != info.id || stamp(&info.path)? != (info.size, info.modified_ms) { return None; }
        let (raw, filled) = files(dir, &info);
        if !raw.is_file() || !filled.is_file() { return None; }
        info.file = raw.to_string_lossy().into_owned();
        info.filled = filled.to_string_lossy().into_owned();
        Some(info)
    }).collect();
    found.sort_by(|a, b| b.id.cmp(&a.id));
    found
}

/// Argumentos do ffmpeg que entregam os quadros [first, first+frames) da mídia em RGB 1024×1024.
fn decode_args(job: &MatteJob) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin"].map(String::from).to_vec();
    // Um pouco antes do quadro pedido: arredondar o tempo nunca pula ele.
    if job.first > 0 { args.extend(["-ss".into(), format!("{:.6}", (job.first as f64 - 0.3) / job.fps)]); }
    let scale = format!("scale={SIDE}:{SIDE}:flags=bilinear,format=rgb24");
    let filter = if job.still { scale } else { format!("fps=fps={:.6}:start_time=0,{scale}", job.fps) };
    args.extend(["-i", &job.path, "-an", "-sn", "-map", "0:v:0", "-vf", &filter, "-frames:v", &job.frames.to_string(), "-f", "rawvideo", "-"].map(String::from));
    args
}

fn begin(dir: PathBuf, job: MatteJob) -> Result<Running, String> {
    if !(job.fps > 0.0 && job.frames > 0) { return Err("Trecho inválido.".into()); }
    let (size, modified_ms) = stamp(&job.path).ok_or("Mídia não encontrada.")?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis();
    let info = MatteInfo {
        id: format!("{now:013}"), path: job.path.clone(), start: job.first as f64 / job.fps, fps: job.fps, frames: 0, still: job.still,
        width: job.width, height: job.height, file: String::new(), filled: String::new(), size, modified_ms,
    };
    let (raw, filled) = files(&dir, &info);
    let create = |path: PathBuf| File::create(path).map(BufWriter::new).map_err(|e| format!("Não foi possível gravar o recorte: {e}"));
    let (raw, filled) = (create(raw)?, create(filled)?);
    let mut child = command(&job.ffmpeg).args(decode_args(&job))
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|_| "ffmpeg não encontrado.".to_string())?;
    let stdout = child.stdout.take().ok_or("ffmpeg sem saída.")?;
    Ok(Running { child, stdout: Arc::new(Mutex::new(stdout)), raw, filled, info, dir })
}

/// Próximo quadro inteiro; vazio = acabou.
fn read_frame(stdout: &mut ChildStdout) -> Result<Vec<u8>, String> {
    let mut frame = vec![0; SIDE * SIDE * 3];
    let mut filled = 0;
    while filled < frame.len() {
        match stdout.read(&mut frame[filled..]).map_err(|e| format!("Leitura do vídeo interrompida: {e}"))? {
            0 => return Ok(Vec::new()),
            n => filled += n,
        }
    }
    Ok(frame)
}

/// Pacote da interface: tamanho do primeiro JPEG (4 bytes) + recorte + recorte com as falhas preenchidas.
fn put(running: &mut Running, packet: &[u8]) -> Result<(), String> {
    let length = u32::from_le_bytes(packet.get(..4).ok_or("Recorte inválido.")?.try_into().unwrap()) as usize;
    let (raw, filled) = packet[4..].split_at_checked(length).ok_or("Recorte inválido.")?;
    if !raw.starts_with(&[0xff, 0xd8]) || !filled.starts_with(&[0xff, 0xd8]) { return Err("Recorte inválido.".into()); }
    running.raw.write_all(raw).and_then(|_| running.filled.write_all(filled)).map_err(|e| format!("Não foi possível gravar o recorte: {e}"))?;
    running.info.frames += 1;
    Ok(())
}

fn remove(dir: &Path, info: &MatteInfo) {
    let (raw, filled) = files(dir, info);
    for path in [dir.join(format!("{}.json", info.id)), raw, filled] { let _ = fs::remove_file(path); }
}

fn finish(mut running: Running) -> Result<(), String> {
    if running.info.frames == 0 {
        remove(&running.dir, &running.info);
        return Err("O ffmpeg não conseguiu ler os quadros deste vídeo.".into());
    }
    running.raw.flush().and_then(|_| running.filled.flush()).map_err(|e| format!("Não foi possível gravar o recorte: {e}"))?;
    let (info, dir) = (running.info.clone(), running.dir.clone());
    let text = serde_json::to_string(&info).map_err(|e| e.to_string())?;
    fs::write(dir.join(format!("{}.json", info.id)), text).map_err(|e| format!("Não foi possível gravar o recorte: {e}"))?;
    // Recortes antigos da mesma mídia que este já cobre por inteiro não servem mais.
    let end = |m: &MatteInfo| m.start + m.frames as f64 / m.fps;
    for old in list(&dir) {
        if old.id != info.id && old.path == info.path && old.start >= info.start - 1e-6 && end(&old) <= end(&info) + 1e-6 { remove(&dir, &old); }
    }
    Ok(())
}

/// O modelo de IA que vem com o app.
#[tauri::command]
pub async fn matte_model(app: tauri::AppHandle) -> Result<tauri::ipc::Response, String> {
    let path = app.path().resource_dir().map_err(|e| e.to_string())?.join("resources").join("birefnet-lite.onnx");
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(path)).await.map_err(|e| e.to_string())?
        .map_err(|e| format!("O modelo de IA não foi encontrado na instalação: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn matte_begin(app: tauri::AppHandle, state: State<MatteState>, job: MatteJob) -> Result<(), String> {
    let mut current = state.0.lock().map_err(|e| e.to_string())?;
    if current.is_some() { return Err("Já há uma remoção de fundo em andamento.".into()); }
    *current = Some(begin(matte_dir(&app)?, job)?);
    Ok(())
}

#[tauri::command]
pub async fn matte_next(state: State<'_, MatteState>) -> Result<tauri::ipc::Response, String> {
    let stdout = state.0.lock().map_err(|e| e.to_string())?.as_ref().ok_or("Remoção de fundo cancelada.")?.stdout.clone();
    let frame = tauri::async_runtime::spawn_blocking(move || read_frame(&mut *stdout.lock().map_err(|e| e.to_string())?)).await.map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(frame))
}

#[tauri::command]
pub fn matte_put(state: State<MatteState>, request: tauri::ipc::Request) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(packet) = request.body() else { return Err("Recorte inválido.".into()) };
    put(state.0.lock().map_err(|e| e.to_string())?.as_mut().ok_or("Remoção de fundo cancelada.")?, packet)
}

#[tauri::command]
pub fn matte_finish(app: tauri::AppHandle, state: State<MatteState>) -> Result<(), String> {
    let running = state.0.lock().map_err(|e| e.to_string())?.take().ok_or("Remoção de fundo cancelada.")?;
    finish(running)?;
    let _ = app.emit("mattes-changed", ());
    Ok(())
}

/// Para a análise e apaga o que ela tinha gravado (se já terminou, não faz nada).
#[tauri::command]
pub fn matte_cancel(state: State<MatteState>) {
    let Ok(mut current) = state.0.lock() else { return };
    if let Some(running) = current.take() {
        let (dir, info) = (running.dir.clone(), running.info.clone());
        drop(running); // fecha os arquivos antes de apagar
        remove(&dir, &info);
    }
}

#[tauri::command]
pub fn matte_list(app: tauri::AppHandle) -> Vec<MatteInfo> {
    matte_dir(&app).map(|dir| list(&dir)).unwrap_or_default()
}

/// Bytes de um recorte pronto, para o preview.
#[tauri::command]
pub async fn matte_read(app: tauri::AppHandle, id: String, filled: bool) -> Result<tauri::ipc::Response, String> {
    let info = matte_list(app).into_iter().find(|info| info.id == id).ok_or("Recorte não encontrado.")?;
    let path = if filled { info.filled } else { info.file };
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(path)).await.map_err(|e| e.to_string())?.map_err(|e| format!("Não foi possível ler o recorte: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(a: &[u8], b: &[u8]) -> Vec<u8> {
        [&(a.len() as u32).to_le_bytes()[..], a, b].concat()
    }

    /// Precisa do ffmpeg instalado; sem ele, só confere o que não depende dele.
    #[test]
    fn analysis_reads_the_right_frames_and_replaces_older_ones() {
        let dir = std::env::temp_dir().join(format!("sve-matte-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let video = dir.join("vídeo & 'um'.mp4").to_string_lossy().into_owned();
        // Cada quadro tem um cinza próprio (8 por quadro): dá para saber qual chegou.
        let made = command("ffmpeg").args(["-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=64x64:r=24:d=1,format=gray,geq=lum='N*8'",
            "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv444p", &video]).status();
        if !made.map(|s| s.success()).unwrap_or(false) { let _ = fs::remove_dir_all(&dir); return; }
        let job = |first, frames| MatteJob { ffmpeg: "ffmpeg".into(), path: video.clone(), first, frames, fps: 24.0, still: false, width: 64, height: 64 };
        let gray = |first| {
            let running = begin(dir.clone(), job(first, 3)).unwrap();
            let mut out = running.stdout.lock().unwrap();
            let mut seen = Vec::new();
            loop { let frame = read_frame(&mut out).unwrap(); if frame.is_empty() { break; } seen.push(frame[0] as i32); }
            seen
        };
        let zero = gray(0);
        let seven = gray(7);
        assert_eq!((zero.len(), seven.len()), (3, 3));
        // 7 quadros depois: 7 × 8 mais claro (faixa de vídeo 16–235 vira 0–255).
        assert!((seven[0] - gray(6)[1]).abs() <= 1 && (seven[1] - seven[0] - 9).abs() <= 2, "{zero:?} {seven:?}");

        let jpeg = [0xff, 0xd8, 1, 0xff, 0xd9];
        let analyze = |first, frames| {
            let mut running = begin(dir.clone(), job(first, frames)).unwrap();
            for _ in 0..frames { put(&mut running, &packet(&jpeg, &jpeg)).unwrap(); }
            assert!(put(&mut running, &packet(&[1, 2], &jpeg)).is_err());
            finish(running).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(3));
        };
        analyze(5, 3);
        analyze(0, 2);
        assert_eq!(list(&dir).len(), 2);
        analyze(0, 12); // cobre os dois
        let all = list(&dir);
        assert_eq!((all.len(), all[0].frames), (1, 12));
        fs::write(&video, b"mudou").unwrap();
        assert!(list(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
