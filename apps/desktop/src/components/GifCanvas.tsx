import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { MediaItem } from "../types";
import { readableUrl } from "../lib/chromaSource";
import { applyPixelEffects, type PixelEffects } from "../lib/pixelEffects";

type Frames = { frames: ImageBitmap[]; times: number[]; total: number; width: number; height: number };
const cache = new Map<string, Promise<Frames | null>>();

/** Quadros do GIF (com o tempo de cada um), decodificados uma vez por mídia. */
function decodeGif(item: MediaItem): Promise<Frames | null> {
  const Decoder = (globalThis as any).ImageDecoder;
  if (!Decoder) return Promise.resolve(null);
  let pending = cache.get(item.id);
  if (!pending) {
    pending = (async () => {
      const url = await readableUrl(item);
      const data = await (await fetch(url)).arrayBuffer();
      const decoder = new Decoder({ data, type: "image/gif" });
      await decoder.tracks.ready;
      const count: number = decoder.tracks.selectedTrack?.frameCount ?? 1;
      const frames: ImageBitmap[] = [], times: number[] = [];
      let total = 0;
      for (let i = 0; i < count; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        times.push(total);
        // GIF sem tempo (ou 0) toca a 10 quadros/s, como os navegadores.
        total += image.duration ? Math.max(0.02, image.duration / 1e6) : 0.1;
        frames.push(await createImageBitmap(image));
        image.close();
      }
      decoder.close();
      return frames.length ? { frames, times, total, width: frames[0].width, height: frames[0].height } : null;
    })().catch(() => null);
    cache.set(item.id, pending);
  }
  return pending;
}

/**
 * GIF no preview seguindo o playhead e a velocidade do clipe (o <img> toca sozinho, no ritmo dele):
 * começa do primeiro quadro no início do clipe e repete, como na exportação.
 * Sem suporte a decodificar GIF, usa o <img> normal.
 */
export default function GifCanvas({ item, elapsed, speed, style, onAspect, chroma, lut, lutStrength }: {
  item: MediaItem; elapsed: number; speed: number; style: CSSProperties; onAspect?: (aspect: number) => void;
} & PixelEffects) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [gif, setGif] = useState<Frames | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    setGif(undefined);
    void decodeGif(item).then((result) => {
      if (!alive) return;
      setGif(result);
      if (result) onAspect?.(result.width / result.height);
    });
    return () => { alive = false; };
  }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const index = gif ? frameAt(gif, Math.max(0, elapsed) * speed) : -1;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !gif || index < 0) return;
    if (canvas.width !== gif.width || canvas.height !== gif.height) { canvas.width = gif.width; canvas.height = gif.height; }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, gif.width, gif.height);
    ctx.drawImage(gif.frames[index], 0, 0);
    if (!chroma && !lut) return;
    const pixels = ctx.getImageData(0, 0, gif.width, gif.height);
    applyPixelEffects(pixels.data, { chroma, lut, lutStrength });
    ctx.putImageData(pixels, 0, 0);
  }, [gif, index, chroma, lut, lutStrength]);

  if (gif === null) return <img className="preview-media" style={style} src={item.url} alt="" draggable={false} />;
  return <canvas ref={ref} className="preview-media" style={style} />;
}

/** Quadro do GIF no instante `t` (segundos da animação, repetindo). */
export function frameAt(gif: Pick<Frames, "times" | "total">, t: number): number {
  if (!gif.times.length) return -1;
  const local = gif.total > 0 ? t % gif.total : 0;
  let low = 0, high = gif.times.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (gif.times[mid] <= local + 1e-9) low = mid; else high = mid - 1;
  }
  return low;
}
