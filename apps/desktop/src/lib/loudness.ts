import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../types";
import { FFMPEG_KEY } from "./settings";
import { LEVELS_PER_SECOND } from "./silence";

const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const cache = new Map<string, Promise<Float32Array>>();

/** Volume da mídia em dB (0 = máximo, -90 = nada), 100 medidas por segundo. Vazio = sem som. O arquivo só é lido. */
export function loadLevels(item: MediaItem): Promise<Float32Array> {
  const key = `${item.id}|${item.url}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = inTauri() && item.path
      ? invoke<ArrayBuffer>("audio_levels", { ffmpeg: localStorage.getItem(FFMPEG_KEY) || null, path: item.path })
        .then((buffer) => Float32Array.from(new Uint8Array(buffer), (value) => -value / 2))
      : decodeLevels(item);
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return pending;
}

/** No navegador (sem ffmpeg): decodifica o arquivo inteiro na memória. */
async function decodeLevels(item: MediaItem): Promise<Float32Array> {
  const bytes = item.file ? await item.file.arrayBuffer() : await (await fetch(item.url)).arrayBuffer();
  const buffer = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
  const block = Math.round(buffer.sampleRate / LEVELS_PER_SECOND);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  return Float32Array.from({ length: Math.ceil(buffer.length / block) }, (_, index) => {
    const from = index * block, to = Math.min(buffer.length, from + block);
    let sum = 0;
    for (let sample = from; sample < to; sample++) {
      let mono = 0;
      for (const channel of channels) mono += channel[sample];
      sum += (mono / channels.length) ** 2;
    }
    return Math.max(-90, 10 * Math.log10(Math.max(1e-12, sum / (to - from))));
  });
}
