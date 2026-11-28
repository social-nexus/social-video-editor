import { invoke } from "@tauri-apps/api/core";
import type { TimelineState } from "../types";
import type { TextRender } from "./render";
import { ensureFont } from "./fonts";
import { typewriterSteps } from "./text";
import { bakedScale, drawText } from "./textRender";
import { placementOf } from "./placement";

/** Máximo de quadros da máquina de escrever (textos muito longos revelam algumas letras por quadro). */
const MAX_TYPEWRITER_FRAMES = 240;

/** Bytes → base64 (para mandar arquivos ao Rust). */
export function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function pngBase64(canvas: OffscreenCanvas): Promise<string> {
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return toBase64(await blob.arrayBuffer());
}

/**
 * Desenha os textos visíveis da timeline em PNGs do tamanho do vídeo (pasta temporária do app)
 * com a mesma função do preview. Devolve, por clipe, o arquivo para a exportação.
 */
export async function prepareTextRenders(state: TimelineState, width: number, height: number,
  onProgress?: (done: number, total: number) => void): Promise<Map<string, TextRender>> {
  const tracks = new Map(state.tracks.map((track) => [track.id, track]));
  const clips = state.clips.filter((clip) => clip.text && tracks.get(clip.trackId)?.kind === "video" && !tracks.get(clip.trackId)?.hidden);
  const renders = new Map<string, TextRender>();
  if (!clips.length) return renders;
  await invoke("clear_render_files");
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d")!;
  let index = 0;
  for (const clip of clips) {
    const text = clip.text!;
    await ensureFont(text.style.font, text.style.weight, text.style.italic);
    const scale = bakedScale(text, placementOf(clip).scale, width, height);
    const name = `t${index++}`;
    const steps = typewriterSteps(text);
    if (text.typewriter > 0 && steps > 0) {
      // Quadro k mostra as primeiras letras até k/frames do total (k = 0: nenhuma).
      const frames = Math.min(steps, MAX_TYPEWRITER_FRAMES);
      let first = "";
      for (let k = 0; k <= frames; k++) {
        drawText(ctx, text, width, height, { scale, chars: k === frames ? Infinity : Math.floor(steps * k / frames) });
        const path = await invoke<string>("write_render_file", { name: `${name}_${String(k).padStart(4, "0")}.png`, data: await pngBase64(canvas) });
        if (k === 0) first = path;
      }
      renders.set(clip.id, { path: first.replace(/_0000\.png$/, "_%04d.png"), rate: frames / text.typewriter, scale });
    } else {
      drawText(ctx, text, width, height, { scale });
      const path = await invoke<string>("write_render_file", { name: `${name}.png`, data: await pngBase64(canvas) });
      renders.set(clip.id, { path, scale });
    }
    onProgress?.(index, clips.length);
  }
  return renders;
}
