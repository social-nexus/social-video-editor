//! Transcrição da fala: guarda o modelo de IA (baixado uma vez, a pedido da pessoa) e lê o som para ele.
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::Manager;

use crate::render::{command, program_or_default};

/// Arquivos do modelo e o tamanho exato de cada um (igual ao speechStore.ts, que confere também a assinatura).
const FILES: [(&str, u64); 5] = [
    ("encoder.onnx", 370_035_242), ("decoder.onnx", 193_566_135), ("config.json", 1_330), ("generation.json", 3_797), ("vocab.json", 1_036_558),
];

fn size_of(name: &str) -> Result<u64, String> {
    FILES.iter().find(|(file, _)| *file == name).map(|(_, size)| *size).ok_or("Arquivo do modelo desconhecido.".into())
}

fn model_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| format!("Pasta do app indisponível: {e}"))?.join("speech-large-v3-turbo"))
}

fn missing(dir: &Path) -> Vec<String> {
    FILES.iter().filter(|(name, size)| fs::metadata(dir.join(name)).map(|m| m.len() != *size).unwrap_or(true)).map(|(name, _)| name.to_string()).collect()
}

/// O que ainda falta baixar (vazio = pronto para usar).
#[tauri::command]
pub fn speech_missing(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    Ok(missing(&model_dir(&app)?))
}

/// Grava um pedaço em `nome.part`; quando o arquivo completa o tamanho certo, ele ganha o nome final.
fn put(dir: &Path, name: &str, offset: u64, bytes: &[u8]) -> Result<(), String> {
    let size = size_of(name)?;
    fs::create_dir_all(dir).map_err(|e| format!("Não foi possível criar a pasta do modelo: {e}"))?;
    let part = dir.join(format!("{name}.part"));
    let mut file = if offset == 0 { fs::File::create(&part) } else { fs::OpenOptions::new().append(true).open(&part) }
        .map_err(|e| format!("Não foi possível gravar o modelo: {e}"))?;
    let at = file.metadata().map_err(|e| e.to_string())?.len();
    if at != offset || offset + bytes.len() as u64 > size { return Err("O modelo foi recebido fora de ordem. Tente de novo.".into()); }
    file.write_all(bytes).and_then(|_| file.flush()).map_err(|e| format!("Não foi possível gravar o modelo (disco cheio?): {e}"))?;
    drop(file);
    if offset + bytes.len() as u64 == size { fs::rename(&part, dir.join(name)).map_err(|e| format!("Não foi possível guardar o modelo: {e}"))?; }
    Ok(())
}

/// Corpo: posição no arquivo (8 bytes), tamanho do nome (1 byte), nome e o pedaço.
#[tauri::command]
pub fn speech_put(app: tauri::AppHandle, request: tauri::ipc::Request) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(packet) = request.body() else { return Err("Pedaço do modelo inválido.".into()) };
    let (name, offset, bytes) = unpack(packet).ok_or("Pedaço do modelo inválido.")?;
    put(&model_dir(&app)?, name, offset, bytes)
}

fn unpack(packet: &[u8]) -> Option<(&str, u64, &[u8])> {
    let offset = u64::from_le_bytes(packet.get(..8)?.try_into().ok()?);
    let end = 9 + *packet.get(8)? as usize;
    Some((std::str::from_utf8(packet.get(9..end)?).ok()?, offset, &packet[end..]))
}

#[tauri::command]
pub async fn speech_read(app: tauri::AppHandle, name: String) -> Result<tauri::ipc::Response, String> {
    size_of(&name)?;
    let path = model_dir(&app)?.join(name);
    tauri::async_runtime::spawn_blocking(move || fs::read(path)).await.map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new).map_err(|e| format!("Não foi possível ler o modelo de IA: {e}"))
}

/// Apaga o modelo baixado (só os arquivos dele).
#[tauri::command]
pub fn speech_remove(app: tauri::AppHandle) -> Result<(), String> {
    let dir = model_dir(&app)?;
    for (name, _) in FILES {
        for file in [dir.join(name), dir.join(format!("{name}.part"))] {
            if file.exists() { fs::remove_file(&file).map_err(|e| format!("Não foi possível apagar o modelo: {e}"))?; }
        }
    }
    let _ = fs::remove_dir(&dir);
    Ok(())
}

/// Som de um trecho da mídia: mono, 16 kHz, 16 bits. A mídia só é lida.
#[tauri::command(async)]
pub fn speech_audio(ffmpeg: Option<String>, path: String, start: f64, duration: f64) -> Result<tauri::ipc::Response, String> {
    // O corte é feito no filtro, depois de alinhar som que começa atrasado: o tempo é o do arquivo.
    let filter = format!("aresample=async=1:first_pts=0,atrim=start={start:.3}:duration={duration:.3}");
    let mut child = command(&program_or_default(ffmpeg))
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i", &path, "-vn", "-sn", "-dn", "-map", "0:a:0?", "-af", &filter,
            "-ac", "1", "-ar", "16000", "-f", "s16le", "-"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|_| "ffmpeg não encontrado.".to_string())?;
    let mut bytes = Vec::new();
    let read = child.stdout.take().ok_or("ffmpeg sem saída.")?.read_to_end(&mut bytes);
    let _ = child.wait();
    read.map_err(|e| format!("Leitura do som interrompida: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_files_are_only_ready_when_complete() {
        let dir = std::env::temp_dir().join(format!("sve-speech-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(missing(&dir).len(), 5);
        put(&dir, "config.json", 0, &[1; 1000]).unwrap();
        assert_eq!(missing(&dir).len(), 5); // ainda é .part
        assert!(put(&dir, "config.json", 500, &[1; 10]).is_err()); // fora de ordem
        assert!(put(&dir, "config.json", 1000, &[1; 331]).is_err()); // grande demais
        put(&dir, "config.json", 1000, &[1; 330]).unwrap();
        assert_eq!(missing(&dir).len(), 4);
        for bad in ["../x", "config.json.part", ""] { assert!(put(&dir, bad, 0, &[1]).is_err(), "{bad}"); }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn packets_are_checked() {
        let mut packet = 7u64.to_le_bytes().to_vec();
        packet.push(2);
        packet.extend(b"abXYZ");
        assert_eq!(unpack(&packet), Some(("ab", 7, &b"XYZ"[..])));
        assert_eq!(unpack(&packet[..10]), None);
        assert_eq!(unpack(&[]), None);
    }
}
