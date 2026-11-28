//! Fontes instaladas no computador (para a lista de fontes dos textos) e arquivos temporários
//! dos textos desenhados para a exportação.
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    data.get(at..at + 2).map(|b| u16::from_be_bytes([b[0], b[1]]))
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    data.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

/// Nome da família de uma fonte (tabela "name"): prefere o nome tipográfico (16) ao de família (1),
/// e o registro do Windows (UTF-16, inglês) aos outros.
fn family_at(data: &[u8], offset: usize) -> Option<String> {
    let tables = u16_at(data, offset + 4)? as usize;
    let mut name_table = None;
    for i in 0..tables {
        let record = offset + 12 + i * 16;
        if data.get(record..record + 4)? == b"name" {
            name_table = Some(u32_at(data, record + 8)? as usize);
            break;
        }
    }
    let table = name_table?;
    let count = u16_at(data, table + 2)? as usize;
    let strings = table + u16_at(data, table + 4)? as usize;
    let mut best: Option<(u8, String)> = None;
    for i in 0..count {
        let record = table + 6 + i * 12;
        let platform = u16_at(data, record)?;
        let language = u16_at(data, record + 4)?;
        let name_id = u16_at(data, record + 6)?;
        if name_id != 1 && name_id != 16 { continue; }
        let length = u16_at(data, record + 8)? as usize;
        let start = strings + u16_at(data, record + 10)? as usize;
        let Some(bytes) = data.get(start..start + length) else { continue };
        let text = match platform {
            0 | 3 => String::from_utf16_lossy(&bytes.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()),
            1 => bytes.iter().map(|&b| b as char).collect(),
            _ => continue,
        };
        let text = text.trim().to_string();
        if text.is_empty() { continue; }
        // Pontuação: nome tipográfico > família; Windows em inglês > outros.
        let score = (if name_id == 16 { 4 } else { 0 }) + (if platform == 3 && language == 0x0409 { 2 } else if platform == 3 { 1 } else { 0 });
        if best.as_ref().map_or(true, |(s, _)| score > *s) { best = Some((score, text)); }
    }
    best.map(|(_, name)| name)
}

/// Família de um arquivo .ttf/.otf (ou da primeira fonte de um .ttc).
pub fn font_family(data: &[u8]) -> Option<String> {
    if data.get(0..4)? == b"ttcf" {
        let first = u32_at(data, 12)? as usize;
        return family_at(data, first);
    }
    family_at(data, 0)
}

fn font_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if cfg!(windows) {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
        dirs.push(Path::new(&windir).join("Fonts"));
        if let Ok(local) = std::env::var("LOCALAPPDATA") { dirs.push(Path::new(&local).join("Microsoft\\Windows\\Fonts")); }
    } else if cfg!(target_os = "macos") {
        dirs.push("/System/Library/Fonts".into());
        dirs.push("/Library/Fonts".into());
        if let Ok(home) = std::env::var("HOME") { dirs.push(Path::new(&home).join("Library/Fonts")); }
    } else {
        dirs.push("/usr/share/fonts".into());
        dirs.push("/usr/local/share/fonts".into());
        if let Ok(home) = std::env::var("HOME") {
            dirs.push(Path::new(&home).join(".fonts"));
            dirs.push(Path::new(&home).join(".local/share/fonts"));
        }
    }
    dirs
}

fn collect(dir: &Path, depth: usize, families: &mut BTreeSet<String>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth < 3 { collect(&path, depth + 1, families); }
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
        if !matches!(ext.as_deref(), Some("ttf" | "otf" | "ttc")) { continue; }
        let Ok(data) = fs::read(&path) else { continue };
        if let Some(name) = font_family(&data) {
            // Fontes de símbolos / internas do sistema começam com ponto ou arroba.
            if !name.starts_with('.') && !name.starts_with('@') { families.insert(name); }
        }
    }
}

/// Famílias das fontes instaladas, em ordem alfabética.
#[tauri::command]
pub async fn list_system_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut families = BTreeSet::new();
        for dir in font_dirs() { collect(&dir, 0, &mut families); }
        let mut list: Vec<String> = families.into_iter().collect();
        list.sort_by_key(|name| name.to_lowercase());
        list
    }).await.unwrap_or_default()
}

/// Pasta temporária dos textos desenhados (PNG) para a exportação.
fn render_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("sve-text");
    fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível preparar os textos: {e}"))?;
    Ok(dir)
}

/// Só letras, números, hífen, sublinhado e ponto (nunca um caminho).
fn safe_file_name(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.len() > 96 || name.starts_with('.')
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
        return Err("Nome de arquivo inválido.".into());
    }
    Ok(name)
}

pub fn decode_base64(text: &str) -> Result<Vec<u8>, String> {
    let value = |c: u8| -> Result<u32, String> {
        match c {
            b'A'..=b'Z' => Ok((c - b'A') as u32),
            b'a'..=b'z' => Ok((c - b'a' + 26) as u32),
            b'0'..=b'9' => Ok((c - b'0' + 52) as u32),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("Dados inválidos.".into()),
        }
    };
    let clean: Vec<u8> = text.bytes().filter(|&c| c != b'=' && !c.is_ascii_whitespace()).collect();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut acc = 0u32;
        for (i, &c) in chunk.iter().enumerate() { acc |= value(c)? << (18 - 6 * i); }
        let bytes = acc.to_be_bytes();
        out.extend_from_slice(&bytes[1..chunk.len()]);
    }
    Ok(out)
}

/// Limpa os textos de uma exportação anterior.
#[tauri::command]
pub fn clear_render_files() -> Result<(), String> {
    let dir = render_dir()?;
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() { let _ = fs::remove_file(entry.path()); }
    }
    Ok(())
}

/// Grava um PNG de texto (em base64) na pasta temporária e devolve o caminho.
#[tauri::command]
pub fn write_render_file(name: String, data: String) -> Result<String, String> {
    let name = safe_file_name(&name)?;
    let path = render_dir()?.join(name);
    fs::write(&path, decode_base64(&data)?).map_err(|e| format!("Não foi possível gravar o texto: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Escala do tamanho no libass: ele trata o tamanho da fonte como a altura da linha do Windows
/// (usWinAscent + usWinDescent), não como o "em" do CSS. Retorna (winAscent + winDescent) / unitsPerEm.
pub fn line_scale(data: &[u8]) -> Option<f64> {
    let offset = if data.get(0..4)? == b"ttcf" { u32_at(data, 12)? as usize } else { 0 };
    let tables = u16_at(data, offset + 4)? as usize;
    let (mut head, mut os2) = (None, None);
    for i in 0..tables {
        let record = offset + 12 + i * 16;
        match data.get(record..record + 4)? {
            b"head" => head = Some(u32_at(data, record + 8)? as usize),
            b"OS/2" => os2 = Some(u32_at(data, record + 8)? as usize),
            _ => {}
        }
    }
    let upm = u16_at(data, head? + 18)? as f64;
    let os2 = os2?;
    let ascent = u16_at(data, os2 + 74)? as f64;
    let descent = u16_at(data, os2 + 76)? as f64;
    if upm <= 0.0 || ascent + descent <= 0.0 { return None; }
    Some((ascent + descent) / upm)
}

/// Pasta da fonte das legendas (só a fonte escolhida, para o libass não trocar por outra).
pub fn caption_font_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("sve-caption-font");
    fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível preparar a fonte das legendas: {e}"))?;
    Ok(dir)
}

#[derive(serde::Serialize)]
pub struct CaptionFont { scale: f64 }

/// Prepara a fonte das legendas para a exportação e devolve a escala do tamanho (ver `line_scale`).
/// Com `data` (fonte do editor, em base64): grava sozinha numa pasta própria. Sem: procura nas fontes instaladas.
#[tauri::command]
pub async fn caption_font(family: String, data: Option<String>) -> Result<CaptionFont, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(data) = data {
            let bytes = decode_base64(&data)?;
            if font_family(&bytes).as_deref() != Some(family.as_str()) { return Err("Arquivo de fonte inválido.".into()); }
            let dir = caption_font_dir()?;
            if let Ok(entries) = fs::read_dir(&dir) { for entry in entries.flatten() { let _ = fs::remove_file(entry.path()); } }
            fs::write(dir.join("caption.ttf"), &bytes).map_err(|e| format!("Não foi possível preparar a fonte das legendas: {e}"))?;
            return Ok(CaptionFont { scale: line_scale(&bytes).unwrap_or(1.33) });
        }
        for dir in font_dirs() {
            if let Some(scale) = find_scale(&dir, &family, 0) { return Ok(CaptionFont { scale }); }
        }
        Ok(CaptionFont { scale: 1.33 })
    }).await.map_err(|e| e.to_string())?
}

fn find_scale(dir: &Path, family: &str, depth: usize) -> Option<f64> {
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth < 3 { if let Some(scale) = find_scale(&path, family, depth + 1) { return Some(scale); } }
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
        if !matches!(ext.as_deref(), Some("ttf" | "otf" | "ttc")) { continue; }
        let Ok(data) = fs::read(&path) else { continue };
        if font_family(&data).as_deref() == Some(family) { if let Some(scale) = line_scale(&data) { return Some(scale); } }
    }
    None
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_base64() {
        assert_eq!(super::decode_base64("").unwrap(), b"");
        assert_eq!(super::decode_base64("Zg==").unwrap(), b"f");
        assert_eq!(super::decode_base64("Zm9vYmFy").unwrap(), b"foobar");
        assert_eq!(super::decode_base64("Zm9vYg==").unwrap(), b"foob");
        assert!(super::decode_base64("Zm9v!").is_err());
    }

    #[test]
    fn file_names_stay_in_the_folder() {
        assert!(super::safe_file_name("t-0f8e_0003.png").is_ok());
        for bad in ["", "../x.png", "a/b.png", r"a\b.png", ".hidden", "C:x.png"] {
            assert!(super::safe_file_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_a_bundled_font_family() {
        let data = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../public/fonts/anton/Anton-Regular.ttf")).unwrap();
        assert_eq!(super::font_family(&data).as_deref(), Some("Anton"));
        let data = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../public/fonts/inter/Inter-Variable.ttf")).unwrap();
        assert_eq!(super::font_family(&data).as_deref(), Some("Inter"));
    }

    #[test]
    fn line_scale_matches_segoe_ui() {
        // Segoe UI: (2210 + 514) / 2048 ≈ 1,33 (o valor usado antes para as legendas).
        let path = std::path::Path::new(&std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into())).join("Fonts").join("segoeui.ttf");
        if let Ok(data) = std::fs::read(path) {
            let scale = super::line_scale(&data).unwrap();
            assert!((scale - 1.33).abs() < 0.005, "{scale}");
        }
        let anton = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../public/fonts/anton/Anton-Regular.ttf")).unwrap();
        assert!(super::line_scale(&anton).unwrap() > 1.0);
    }
}
