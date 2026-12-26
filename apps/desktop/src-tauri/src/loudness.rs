//! Volume do som ao longo da mídia, para achar as pausas. O arquivo é lido aos poucos (vídeos longos não enchem a memória).
use std::io::Read;
use std::process::Stdio;

use crate::render::{command, program_or_default};

const SAMPLE_RATE: usize = 16_000;
/// Uma medida a cada 10 ms (igual ao LEVELS_PER_SECOND do silence.ts).
const BLOCK: usize = SAMPLE_RATE / 100;

/// Volume médio (RMS) do bloco em meios decibéis abaixo do máximo: 0 = 0 dB, 60 = -30 dB, 180 = -90 dB ou menos.
fn level(samples: &[u8]) -> u8 {
    let count = samples.len() / 2;
    if count == 0 { return 180; }
    let sum: f64 = samples.chunks_exact(2).map(|pair| { let value = i16::from_le_bytes([pair[0], pair[1]]) as f64 / 32768.0; value * value }).sum();
    let db = 10.0 * (sum / count as f64).max(1e-12).log10();
    (-db * 2.0).round().clamp(0.0, 180.0) as u8
}

fn measure(mut stream: impl Read) -> std::io::Result<Vec<u8>> {
    let mut levels = Vec::new();
    let mut block = [0u8; BLOCK * 2];
    loop {
        let mut filled = 0;
        while filled < block.len() {
            match stream.read(&mut block[filled..])? { 0 => break, n => filled += n }
        }
        if filled >= 2 { levels.push(level(&block[..filled])); }
        if filled < block.len() { return Ok(levels); }
    }
}

/// Um byte por 10 ms de som; vazio = a mídia não tem som.
#[tauri::command(async)]
pub fn audio_levels(ffmpeg: Option<String>, path: String) -> Result<tauri::ipc::Response, String> {
    let rate = SAMPLE_RATE.to_string();
    let mut child = command(&program_or_default(ffmpeg))
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i", &path, "-vn", "-sn", "-dn", "-map", "0:a:0?",
            // Som que começa depois da imagem ganha o silêncio que falta: o tempo medido é o tempo do arquivo.
            "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", &rate, "-f", "s16le", "-"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|_| "ffmpeg não encontrado.".to_string())?;
    let levels = child.stdout.take().ok_or("ffmpeg sem saída.".to_string()).and_then(|stdout| measure(std::io::BufReader::new(stdout)).map_err(|e| format!("Leitura do som interrompida: {e}")));
    if levels.is_err() { let _ = child.kill(); }
    let _ = child.wait();
    levels.map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_are_half_decibels_every_10_ms() {
        let tone = |value: i16| std::iter::repeat(value.to_le_bytes()).take(BLOCK).flatten().collect::<Vec<u8>>();
        let mut bytes = tone(16384); // metade do máximo = -6 dB
        bytes.extend(tone(0));
        bytes.extend(&tone(16384)[..BLOCK]); // sobra: meio bloco
        assert_eq!(measure(&bytes[..]).unwrap(), vec![12, 180, 12]);
        assert!(measure(&[][..]).unwrap().is_empty());
    }
}
