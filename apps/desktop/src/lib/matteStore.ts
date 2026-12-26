import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MediaItem, TimelineClip, TimelineState } from "../types";
import { clipSpeed } from "./timeline";
import { FFMPEG_KEY } from "./settings";
import type { MediaDetails } from "./interchange";
import { coveringMatte, jpegOffsets, matteFps, matteIndex, matteRange, type MatteInfo } from "./matteCore";
import type { MatteReply, MatteRequest } from "./matteWorker";

/**
 * Remoção de fundo com IA: guarda a lista dos recortes prontos, faz a análise (uma por vez) e lê os recortes
 * para o preview. Os arquivos ficam na pasta do app; a mídia original nunca é alterada.
 */
const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type MatteJob = { path: string; name: string; done: number; total: number; startedAt: number | null };
type Store = { list: MatteInfo[]; job: MatteJob | null };
let store: Store = { list: [], job: null };
const listeners = new Set<() => void>();
const update = (change: Partial<Store>) => { store = { ...store, ...change }; listeners.forEach((listener) => listener()); };

let connected = false;
const refresh = () => invoke<MatteInfo[]>("matte_list").then((list) => update({ list })).catch((error) => console.warn("recortes: não foi possível listar", error));
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!connected && inTauri()) {
    connected = true;
    void refresh();
    // A janela separada do preview fica sabendo dos recortes novos.
    void listen("mattes-changed", refresh);
  }
  return () => { listeners.delete(listener); };
}
export const useMattes = () => useSyncExternalStore(subscribe, () => store);

const isGif = (item: MediaItem) => /\.gif$/i.test(item.path ?? item.name);
/** Por que esta mídia não pode ter o fundo removido (null = pode). */
export const matteBlocked = (item: MediaItem | null): string | null =>
  !item ? "Vincule a mídia primeiro." : isGif(item) ? "GIF animado ainda não dá: converta para vídeo antes."
    : !inTauri() || !item.path ? "A remoção de fundo só funciona no aplicativo." : null;

/** O recorte pronto que serve para este clipe. */
export const matteOf = (list: MatteInfo[], clip: TimelineClip, item: MediaItem | undefined | null) =>
  item ? coveringMatte(list, item.path, clip.inPoint, clip.inPoint + clip.duration * clipSpeed(clip)) : undefined;

let cancelled = false;
export const cancelMatte = () => { cancelled = true; };

/** Analisa o trecho do clipe. Devolve false se a pessoa cancelou. */
export async function analyzeMatte(clip: TimelineClip, item: MediaItem): Promise<boolean> {
  if (store.job) throw new Error("Já há uma remoção de fundo em andamento.");
  const path = item.path!, still = item.kind === "image";
  cancelled = false;
  update({ job: { path, name: item.name, done: 0, total: 1, startedAt: null } });
  let worker: Worker | null = null;
  try {
    const ffmpeg = localStorage.getItem(FFMPEG_KEY) || "ffmpeg";
    const [details] = await invoke<(MediaDetails | null)[]>("media_details", { ffmpeg, paths: [path] });
    if (!details?.width || !details.height) throw new Error("Não foi possível ler a mídia. Confira se o ffmpeg está instalado.");
    const fps = still ? 1 : matteFps(details.fps);
    const range = still ? { first: 0, frames: 1 } : matteRange(clip.inPoint, clip.inPoint + clip.duration * clipSpeed(clip), fps, details.duration);
    update({ job: { ...store.job!, total: range.frames } });

    worker = new Worker(new URL("./matteWorker.ts", import.meta.url), { type: "module" });
    // Respostas na ordem dos pedidos.
    const waiting: { resolve: (reply: MatteReply) => void; reject: (error: Error) => void }[] = [];
    let broken: Error | null = null;
    const fail = (error: Error) => { broken = error; waiting.splice(0).forEach((entry) => entry.reject(error)); };
    worker.onmessage = (event: MessageEvent<MatteReply>) => {
      if (event.data.type === "error") fail(new Error(event.data.message));
      else waiting.shift()?.resolve(event.data);
    };
    worker.onerror = (event) => fail(new Error(event.message || "A remoção de fundo parou de funcionar."));
    const ask = (message: MatteRequest, transfer: ArrayBuffer[]) => {
      const reply = new Promise<MatteReply>((resolve, reject) => { if (broken) reject(broken); else waiting.push({ resolve, reject }); });
      reply.catch(() => undefined);
      worker!.postMessage(message, transfer);
      return reply;
    };
    const model = await invoke<ArrayBuffer>("matte_model");
    await ask({ type: "start", model }, [model]);
    if (cancelled) return false;

    await invoke("matte_begin", { job: { ffmpeg, path, first: range.first, frames: range.frames, fps, still, width: details.width, height: details.height } });
    const store_ = async (reply: MatteReply) => {
      if (reply.type !== "mattes") return;
      for (const [raw, filled] of reply.pairs) {
        // Um pacote só: tamanho do primeiro (4 bytes) + os dois JPEGs.
        const packet = new Uint8Array(4 + raw.byteLength + filled.byteLength);
        new DataView(packet.buffer).setUint32(0, raw.byteLength, true);
        packet.set(new Uint8Array(raw), 4);
        packet.set(new Uint8Array(filled), 4 + raw.byteLength);
        await invoke("matte_put", packet);
      }
    };
    let done = 0;
    update({ job: { ...store.job!, startedAt: Date.now() } });
    // Lê o próximo quadro enquanto a placa trabalha no atual.
    let next = invoke<ArrayBuffer>("matte_next");
    next.catch(() => undefined);
    for (;;) {
      const frame = await next;
      if (cancelled) return false;
      if (!frame.byteLength) break;
      next = invoke<ArrayBuffer>("matte_next");
      next.catch(() => undefined);
      await store_(await ask({ type: "frame", data: frame }, [frame]));
      update({ job: { ...store.job!, done: ++done } });
    }
    await store_(await ask({ type: "end" }, []));
    if (cancelled) return false;
    await invoke("matte_finish");
    await refresh();
    return true;
  } finally {
    worker?.terminate();
    await invoke("matte_cancel").catch(() => undefined); // já terminou: não faz nada
    update({ job: null });
  }
}

// ---- Leitura para o preview ------------------------------------------------------

/** Os quadros de um recorte: o arquivo fica na memória (JPEGs) e só os quadros perto do playhead são abertos. */
export class MatteFrames {
  private cache = new Map<number, ImageBitmap | null>();
  constructor(readonly info: MatteInfo, private bytes: Uint8Array, private offsets = jpegOffsets(bytes)) {}

  /** Recorte para este instante da mídia. Ainda abrindo: o mais próximo que já abriu (ou null). */
  at(time: number): { index: number; image: ImageBitmap } | null {
    const index = Math.min(this.offsets.length - 1, matteIndex(this.info, time));
    for (let i = index; i <= Math.min(this.offsets.length - 1, index + 8); i++) this.open(i);
    for (const key of this.cache.keys()) if (key < index - 6 || key > index + 12) { this.cache.get(key)?.close(); this.cache.delete(key); }
    for (const near of [0, -1, 1, -2, 2, -3]) {
      const image = this.cache.get(index + near);
      if (image) return { index: index + near, image };
    }
    return null;
  }
  private open(index: number) {
    if (this.cache.has(index)) return;
    this.cache.set(index, null);
    const [from, to] = this.offsets[index];
    createImageBitmap(new Blob([this.bytes.subarray(from, to) as BlobPart], { type: "image/jpeg" })).then((image) => {
      if (this.cache.has(index)) this.cache.set(index, image); else image.close();
    }).catch(() => undefined);
  }
}

const loaded = new Map<string, Promise<MatteFrames>>();
/** Lê os quadros de um recorte (os dois últimos usados ficam na memória). */
export function loadMatteFrames(info: MatteInfo, fill: boolean): Promise<MatteFrames> {
  const key = `${info.id}:${fill}`;
  let pending = loaded.get(key);
  if (pending) loaded.delete(key);
  else {
    pending = invoke<ArrayBuffer>("matte_read", { id: info.id, filled: fill }).then((buffer) => new MatteFrames(info, new Uint8Array(buffer)));
    pending.catch(() => loaded.delete(key));
  }
  loaded.set(key, pending);
  while (loaded.size > 6) loaded.delete(loaded.keys().next().value!);
  return pending;
}

/** Recortes para a exportação, por clipe; e quantos clipes pedem um recorte que ainda não existe. */
export async function prepareMattes(state: TimelineState, media: MediaItem[]): Promise<{ mattes: Map<string, MatteInfo>; missing: number }> {
  const mattes = new Map<string, MatteInfo>();
  const visible = new Set(state.tracks.filter((track) => track.kind === "video" && !track.hidden).map((track) => track.id));
  const wanted = state.clips.filter((clip) => clip.matte && !clip.text && visible.has(clip.trackId));
  if (!wanted.length || !inTauri()) return { mattes, missing: wanted.length };
  const list = await invoke<MatteInfo[]>("matte_list");
  for (const clip of wanted) {
    const info = matteOf(list, clip, media.find((item) => item.id === clip.mediaId));
    if (info) mattes.set(clip.id, info);
  }
  return { mattes, missing: wanted.length - mattes.size };
}
