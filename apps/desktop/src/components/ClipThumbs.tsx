import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../types";
import { FFMPEG_KEY } from "../lib/settings";

/** A partir desta altura de trilha, os clipes mostram a imagem / o primeiro quadro do vídeo. */
export const THUMB_MIN_HEIGHT = 56;

const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const cache = new Map<string, Promise<string | null>>();

/** Miniatura do vídeo no instante (arredondado a 1 s para reaproveitar), tirada pelo ffmpeg. */
function videoThumb(item: MediaItem, time: number): Promise<string | null> {
  if (!inTauri() || !item.path) return Promise.resolve(null);
  const at = Math.max(0, Math.round(time));
  const key = `${item.path}@${at}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = invoke<string>("media_thumbnail", { ffmpeg: localStorage.getItem(FFMPEG_KEY) || null, path: item.path, seconds: at }).catch(() => null);
    cache.set(key, pending);
  }
  return pending;
}

/** Imagem do clipe repetida ao longo dele (trilhas altas), como nos editores de vídeo. */
export default function ClipThumbs({ item, time }: { item: MediaItem; time: number }) {
  const [url, setUrl] = useState<string | null>(item.kind === "image" ? item.url : null);
  useEffect(() => {
    if (item.kind === "image") { setUrl(item.missing ? null : item.url); return; }
    let alive = true;
    void videoThumb(item, time).then((found) => { if (alive) setUrl(found); });
    return () => { alive = false; };
  }, [item.id, item.url, item.kind, item.missing, Math.round(time)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!url) return null;
  return <div className="clip-thumbs" style={{ backgroundImage: `url("${url}")` }} />;
}
