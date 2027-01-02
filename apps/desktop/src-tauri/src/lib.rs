use std::fs;
use std::path::Path;
use tauri::Manager;

mod agent;
mod fonts;
mod loudness;
mod reference;
mod speech;
mod matte;
mod render;
mod voice;

#[derive(serde::Serialize)]
struct MediaFileInfo {
    exists: bool,
    size: u64,
}

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
fn save_project_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents)
        .map_err(|error| format!("Não foi possível salvar o projeto: {error}"))
}

#[tauri::command]
fn read_project_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path)
        .map_err(|error| format!("Não foi possível abrir o projeto: {error}"))
}

/// Verifica os arquivos de mídia e libera cada arquivo existente no asset protocol,
/// para que o preview funcione em qualquer drive (ex.: D:\), e não só nas pastas
/// fixas do tauri.conf.json. Só libera arquivos individuais, nunca pastas inteiras.
#[tauri::command]
fn media_file_info(app: tauri::AppHandle, paths: Vec<String>) -> Vec<MediaFileInfo> {
    let scope = app.asset_protocol_scope();
    paths.iter().map(|path| {
        match fs::metadata(Path::new(path)) {
            Ok(metadata) if metadata.is_file() => {
                let _ = scope.allow_file(path);
                MediaFileInfo { exists: true, size: metadata.len() }
            }
            _ => MediaFileInfo { exists: false, size: 0 },
        }
    }).collect()
}

/// Pasta das cópias de segurança (dados do app, nunca a pasta do projeto).
fn autosave_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("Pasta do app indisponível: {e}"))?.join("autosave");
    fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível criar a pasta de cópias: {e}"))?;
    Ok(dir)
}

/// Só letras, números e hífen: o id nunca vira um caminho para fora da pasta de cópias.
fn safe_autosave_id(id: &str) -> Result<String, String> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Identificador de cópia inválido.".into());
    }
    Ok(id.to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AutosaveEntry {
    id: String,
    path: String,
    modified_ms: u64,
}

/// Grava a cópia de segurança do projeto aberto (escreve num temporário e troca, para não ficar pela metade).
#[tauri::command]
fn autosave_write(app: tauri::AppHandle, id: String, contents: String) -> Result<String, String> {
    let id = safe_autosave_id(&id)?;
    let dir = autosave_dir(&app)?;
    let final_path = dir.join(format!("{id}.sveproj"));
    let temp_path = dir.join(format!("{id}.tmp"));
    fs::write(&temp_path, contents).map_err(|e| format!("Não foi possível gravar a cópia: {e}"))?;
    fs::rename(&temp_path, &final_path).map_err(|e| format!("Não foi possível gravar a cópia: {e}"))?;
    Ok(final_path.to_string_lossy().into_owned())
}

/// Cópias de segurança que ficaram para trás (o editor fechou sem salvar).
#[tauri::command]
fn autosave_list(app: tauri::AppHandle) -> Vec<AutosaveEntry> {
    let Ok(dir) = autosave_dir(&app) else { return Vec::new() };
    let Ok(entries) = fs::read_dir(&dir) else { return Vec::new() };
    let mut list: Vec<AutosaveEntry> = entries.filter_map(|entry| entry.ok()).filter_map(|entry| {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("sveproj") { return None; }
        let id = path.file_stem()?.to_str()?.to_string();
        let modified_ms = entry.metadata().ok()?.modified().ok()?
            .duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
        Some(AutosaveEntry { id, path: path.to_string_lossy().into_owned(), modified_ms })
    }).collect();
    list.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    list
}

/// Apaga uma cópia de segurança (depois de salvar, ao descartar ou ao recuperar e salvar).
#[tauri::command]
fn autosave_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let id = safe_autosave_id(&id)?;
    let path = autosave_dir(&app)?.join(format!("{id}.sveproj"));
    if path.is_file() { fs::remove_file(&path).map_err(|e| format!("Não foi possível apagar a cópia: {e}"))?; }
    Ok(())
}

/// Nome livre para um arquivo novo: "nome.wav", "nome-2.wav"… (nunca sobrescreve).
fn free_path(dir: &Path, name: &str) -> std::path::PathBuf {
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    let mut path = dir.join(name);
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{stem}-{n}.{ext}"));
        n += 1;
    }
    path
}

/// Só letras, números, hífen e sublinhado, terminando em .wav.
fn safe_recording_name(name: &str) -> Result<&str, String> {
    let stem = name.strip_suffix(".wav").ok_or("A gravação precisa ser .wav.")?;
    if stem.is_empty() || stem.len() > 80 || !stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Nome de gravação inválido.".into());
    }
    Ok(name)
}

/// Grava a narração (WAV em base64): na pasta "Narrações" ao lado do projeto salvo, ou na pasta do app.
/// Arquivo sempre novo (nunca sobrescreve). Devolve o caminho.
#[tauri::command]
fn save_recording(app: tauri::AppHandle, project_path: Option<String>, name: String, data: String) -> Result<String, String> {
    let name = safe_recording_name(&name)?;
    let dir = match project_path.as_deref().map(Path::new).and_then(|p| p.parent()).filter(|p| p.is_dir()) {
        Some(folder) => folder.join("Narrações"),
        None => app.path().app_data_dir().map_err(|e| format!("Pasta do app indisponível: {e}"))?.join("recordings"),
    };
    fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível criar a pasta da narração: {e}"))?;
    let bytes = fonts::decode_base64(&data)?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" { return Err("Gravação inválida.".into()); }
    let path = free_path(&dir, name);
    fs::write(&path, bytes).map_err(|e| format!("Não foi possível gravar a narração: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Diz se cada arquivo existe (projetos recentes que foram movidos ou apagados).
#[tauri::command]
fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|path| Path::new(path).is_file()).collect()
}

/// Lê um arquivo de texto (ex.: legenda). Se não for UTF-8, lê como Latin-1/Windows-1252.
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|error| format!("Não foi possível ler o arquivo: {error}"))?;
    match String::from_utf8(bytes) {
        Ok(text) => Ok(text),
        Err(error) => Ok(error.into_bytes().iter().map(|&byte| byte as char).collect()),
    }
}

/// Grava um arquivo de texto (ex.: legenda exportada), sempre em UTF-8.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents).map_err(|error| format!("Não foi possível gravar o arquivo: {error}"))
}

/// Links que o app pode abrir no navegador padrão (só estes, nada vindo de projetos ou mídias).
const ALLOWED_LINKS: &[&str] = &["https://discord.gg/nEjHQzgz3d"];

/// Abre um link permitido no navegador padrão do sistema.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !ALLOWED_LINKS.contains(&url.as_str()) { return Err("Link não permitido.".into()); }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer").arg(&url).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|error| format!("Não foi possível abrir o link: {error}"))
}

/// Bytes de um arquivo de mídia (chroma key no preview: a mídia precisa vir da memória para o
/// canvas poder ler os pixels). Só arquivos de mídia, até 1 GB.
#[tauri::command]
async fn read_media_file(path: String) -> Result<tauri::ipc::Response, String> {
    let file = Path::new(&path);
    let ext = file.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
    if !MEDIA_EXTENSIONS.contains(&ext.as_str()) { return Err("Não é um arquivo de mídia.".into()); }
    let size = fs::metadata(file).map_err(|e| format!("Mídia não encontrada: {e}"))?.len();
    if size > 1024 * 1024 * 1024 { return Err("Arquivo grande demais para o preview com chroma key (mais de 1 GB).".into()); }
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(path)).await.map_err(|e| e.to_string())?
        .map_err(|e| format!("Não foi possível ler a mídia: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

const MEDIA_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "avi", "m4v",
    "jpg", "jpeg", "png", "webp", "gif", "bmp",
    "mp3", "wav", "m4a", "aac", "flac", "ogg",
];

/// Lista os arquivos de mídia de uma pasta (sem entrar em subpastas), em ordem de nome.
#[tauri::command]
fn list_media_files(folder: String) -> Result<Vec<String>, String> {
    let entries = fs::read_dir(&folder)
        .map_err(|error| format!("Não foi possível ler a pasta: {error}"))?;
    let mut files: Vec<String> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.is_file())
        .filter(|path| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| MEDIA_EXTENSIONS.contains(&ext.to_lowercase().as_str()))
                .unwrap_or(false)
        })
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    files.sort_by_key(|path| path.to_lowercase());
    Ok(files)
}

fn context() -> tauri::Context { tauri::generate_context!() }

/// Ponte entre um agente de IA e o editor aberto (sem janela).
pub fn run_mcp() { agent::bridge(&context().config().identifier) }

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(render::RenderState::default())
        .manage(matte::MatteState::default())
        .manage(agent::AgentState::default())
        .invoke_handler(tauri::generate_handler![
            app_version, save_project_file, read_project_file, media_file_info, list_media_files, read_text_file, write_text_file, paths_exist, autosave_write, autosave_list, autosave_remove, save_recording, read_media_file, open_link,
            render::ffmpeg_info, render::probe_media, render::media_details, render::start_render, render::cancel_render, render::pick_encoder, render::media_thumbnail, render::media_frame, render::render_frame,
            agent::agent_start, agent::agent_stop, agent::agent_reply, agent::agent_program,
            matte::matte_model, matte::matte_begin, matte::matte_next, matte::matte_put, matte::matte_finish, matte::matte_cancel, matte::matte_list, matte::matte_read, loudness::audio_levels, reference::reference_scan, reference::reference_frames, speech::speech_missing, speech::speech_put, speech::speech_read, speech::speech_remove, speech::speech_audio, voice::voice_files, voice::voice_make,
            fonts::list_system_fonts, fonts::clear_render_files, fonts::write_render_file, fonts::caption_font
        ])
        // Fechou o editor: a janela separada do preview fecha junto (o app não fica aberto só com ela).
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                agent::stop(&window.state::<agent::AgentState>());
                window.app_handle().exit(0);
            }
        })
        .run(context())
        .expect("erro ao iniciar Social Video Editor");
}

#[cfg(test)]
mod tests {
    #[test]
    fn recordings_never_overwrite_or_escape() {
        assert!(super::safe_recording_name("narracao-2026-11-28_14-05-09.wav").is_ok());
        for bad in ["", ".wav", "x.mp3", "../x.wav", r"a\b.wav", "a b.wav"] {
            assert!(super::safe_recording_name(bad).is_err(), "{bad}");
        }
        let dir = std::env::temp_dir().join(format!("sve-rec-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.wav"), b"x").unwrap();
        assert_eq!(super::free_path(&dir, "a.wav"), dir.join("a-2.wav"));
        assert_eq!(super::free_path(&dir, "b.wav"), dir.join("b.wav"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn autosave_id_never_leaves_the_folder() {
        assert!(super::safe_autosave_id("0f8e2c1a-1b2c-4d3e-9f00-123456789abc").is_ok());
        for bad in ["", "../x", "a/b", r"a\b", "C:", "x.sveproj", &"a".repeat(65)] {
            assert!(super::safe_autosave_id(bad).is_err(), "{bad}");
        }
    }
}
