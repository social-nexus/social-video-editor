import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../types";
import { FFMPEG_KEY } from "./settings";
import { detectKeyColor } from "./chroma";

/**
 * No app, os arquivos do disco chegam ao preview por outra origem, e o canvas não pode ler os pixels deles.
 * Para o chroma key, a mídia é lida pelo Rust e entra na memória (mesma origem): aí o canvas lê.
 */
const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const cache = new Map<string, Promise<string>>();

const MIME: Record<string, string> = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", avi: "video/x-msvideo",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp",
};

/** Endereço que o canvas pode ler (no navegador, o próprio; no app, uma cópia na memória). */
export function readableUrl(item: MediaItem): Promise<string> {
  if (!inTauri() || !item.path || item.url.startsWith("blob:")) return Promise.resolve(item.url);
  const path = item.path;
  let pending = cache.get(path);
  if (!pending) {
    pending = invoke<ArrayBuffer>("read_media_file", { path }).then((buffer) => {
      const ext = path.split(".").pop()?.toLowerCase() ?? "";
      return URL.createObjectURL(new Blob([buffer], { type: MIME[ext] ?? "application/octet-stream" }));
    });
    pending.catch(() => cache.delete(path));
    cache.set(path, pending);
  }
  return pending;
}

/**
 * Um quadro da mídia (data: URL, sempre legível) para achar ou escolher a cor do fundo.
 * No app, tirado pelo ffmpeg; no navegador, desenhado a partir do próprio arquivo.
 */
export async function mediaFrame(item: MediaItem, time: number): Promise<string> {
  if (inTauri() && item.path) {
    return invoke<string>("media_frame", { ffmpeg: localStorage.getItem(FFMPEG_KEY) || null, path: item.path, seconds: Math.max(0, time) });
  }
  const element = await new Promise<HTMLImageElement | HTMLVideoElement>((resolve, reject) => {
    if (item.kind === "image") {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("imagem"));
      img.src = item.url;
    } else {
      const video = document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      video.onloadeddata = () => { video.currentTime = Math.max(0, time); };
      video.onseeked = () => resolve(video);
      video.onerror = () => reject(new Error("vídeo"));
      video.src = item.url;
    }
  });
  const w = element instanceof HTMLVideoElement ? element.videoWidth : element.naturalWidth;
  const h = element instanceof HTMLVideoElement ? element.videoHeight : element.naturalHeight;
  const scale = Math.min(1, 480 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d")!.drawImage(element, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Pixels de um quadro (data: URL) para detectar ou escolher a cor. */
export async function framePixels(dataUrl: string): Promise<ImageData> {
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = dataUrl; });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

export const detectFromPixels = (pixels: ImageData) => detectKeyColor(pixels.data, pixels.width, pixels.height);

/** Cor (#rrggbb) do pixel; média de 3×3 em volta, para o ruído do vídeo não atrapalhar. */
export function pickColor(pixels: ImageData, x: number, y: number): string {
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const px = Math.min(pixels.width - 1, Math.max(0, Math.round(x) + dx)), py = Math.min(pixels.height - 1, Math.max(0, Math.round(y) + dy));
    const i = (py * pixels.width + px) * 4;
    r += pixels.data[i]; g += pixels.data[i + 1]; b += pixels.data[i + 2]; n++;
  }
  const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}
