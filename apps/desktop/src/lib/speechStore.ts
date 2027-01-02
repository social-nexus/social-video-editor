import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { MediaItem } from "../types";
import { FFMPEG_KEY } from "./settings";
import type { SpeechRange } from "./speech";
import { SPEECH_RATE, type SpeechWord } from "./speechCore";
import type { SpeechReply, SpeechRequest } from "./speechWorker";

/**
 * Transcrição: baixa o modelo de IA uma vez (só quando a pessoa pede), guarda na pasta do app e ouve os trechos.
 * O som nunca sai do computador; a internet só serve para baixar o modelo.
 */
const REPO = "https://huggingface.co/onnx-community/whisper-large-v3-turbo_timestamped/resolve/b3f77bf9a8c4d5ea3415827033d1ffea7955fd9a/";
/** Versão fixa, conferida pela assinatura de cada arquivo. Tamanhos iguais aos do speech.rs. */
const FILES = [
  { name: "config.json", from: "config.json", size: 1330, sha256: "32c02d1dfb9a93ff236cdcf0f741f8f3a4cedb437c407a361a022451ac009131" },
  { name: "generation.json", from: "generation_config.json", size: 3797, sha256: "8568ddf83476167b4607014956b87142763fa6923e71259a606734beb39bdfc8" },
  { name: "vocab.json", from: "vocab.json", size: 1036558, sha256: "e2aa043ef015641d363d8288e7c241c85e36a5c761fb303598e0710233344387" },
  { name: "decoder.onnx", from: "onnx/decoder_model_merged_q4f16.onnx", size: 193566135, sha256: "617e5b4f91ca190c43fa4d3bd2e671cfbee19c9a6ac4890f0a4bbaf658f00cf4" },
  { name: "encoder.onnx", from: "onnx/encoder_model_q4f16.onnx", size: 370035242, sha256: "65261f977474ce30e46ed2c2b885e8ef68ef917941f78af48b098b86fad1adaa" },
];
export const MODEL_BYTES = FILES.reduce((sum, file) => sum + file.size, 0);
export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** `ready`: null = ainda conferindo. `download`: bytes já recebidos (null = parado). */
type Store = { ready: boolean | null; download: number | null; error: string | null };
let store: Store = { ready: null, download: null, error: null };
const listeners = new Set<() => void>();
const update = (change: Partial<Store>) => { store = { ...store, ...change }; listeners.forEach((listener) => listener()); };
const check = () => invoke<string[]>("speech_missing").then((missing) => { update({ ready: !missing.length }); return missing; });
export const useSpeechModel = () => useSyncExternalStore((listener) => {
  listeners.add(listener);
  if (store.ready === null && inTauri()) void check().catch((error) => update({ error: String(error) }));
  return () => { listeners.delete(listener); };
}, () => store);

/** O modelo está neste computador? */
export const speechReady = async () => !(await check()).length;

let abort: AbortController | null = null;
export const cancelDownload = () => abort?.abort();

/** Um arquivo inteiro; se a conexão cair, continua de onde parou. */
async function fetchFile(file: typeof FILES[number], signal: AbortSignal, progress: (bytes: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const data = new Uint8Array(file.size);
  let at = 0;
  for (let attempt = 0; ; attempt++) {
    const before = at;
    try {
      const response = await fetch(REPO + file.from, { signal, headers: at ? { Range: `bytes=${at}-` } : {} });
      if (!response.ok || !response.body) throw new Error(`o servidor respondeu ${response.status}`);
      if (at && response.status !== 206) at = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (at + value.length > file.size) throw new Error("tamanho inesperado");
        data.set(value, at);
        at += value.length;
        progress(at);
      }
      if (at < file.size) throw new Error("a conexão caiu");
      break;
    } catch (error) {
      if (signal.aborted) throw error;
      if (at > before) attempt = 0; // andou: a conexão está viva
      if (attempt >= 3) throw new Error(`Não foi possível baixar o modelo (${error instanceof Error ? error.message : error}). Confira a internet e tente de novo.`);
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== file.sha256) throw new Error("O modelo baixado não confere com o original e foi descartado. Tente de novo.");
  return data;
}

const CHUNK = 8 << 20;
let downloading: Promise<void> | null = null;
/** Baixa o que falta. Se já há um download em andamento, acompanha esse. */
export const downloadModel = (): Promise<void> => downloading ??= download().finally(() => { downloading = null; });

/** Baixa contando o progresso (0–1). Devolve falso se a pessoa cancelou. */
export async function downloadSpeechModel(progress: (share: number) => void): Promise<boolean> {
  const listener = () => progress((store.download ?? 0) / MODEL_BYTES);
  listeners.add(listener);
  try { await downloadModel(); } finally { listeners.delete(listener); }
  if (store.error) throw new Error(store.error);
  return store.ready === true;
}

async function download(): Promise<void> {
  abort = new AbortController();
  update({ download: 0, error: null });
  try {
    const missing = new Set(await check());
    let done = FILES.filter((file) => !missing.has(file.name)).reduce((sum, file) => sum + file.size, 0);
    for (const file of FILES.filter((entry) => missing.has(entry.name))) {
      let shown = 0;
      const data = await fetchFile(file, abort.signal, (bytes) => { if (bytes - shown > 1e6 || bytes < shown) { shown = bytes; update({ download: done + bytes }); } });
      const name = new TextEncoder().encode(file.name);
      for (let at = 0; at < data.length; at += CHUNK) {
        const part = data.subarray(at, at + CHUNK), packet = new Uint8Array(9 + name.length + part.length);
        new DataView(packet.buffer).setBigUint64(0, BigInt(at), true);
        packet[8] = name.length;
        packet.set(name, 9);
        packet.set(part, 9 + name.length);
        await invoke("speech_put", packet);
      }
      done += file.size;
      update({ download: done });
    }
  } catch (error) {
    if (!abort.signal.aborted) update({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    abort = null;
    update({ download: null });
    await check().catch(() => undefined);
  }
}

export async function removeModel(): Promise<void> {
  await invoke("speech_remove").catch((error) => update({ error: String(error) }));
  await check().catch(() => undefined);
}

let stop: (() => void) | null = null;
export const cancelSpeech = () => stop?.();
export type Heard = { words: Map<string, SpeechWord[]>; language: string };

/** Ouve os trechos. Devolve as palavras de cada mídia (no tempo do arquivo), ou null se a pessoa cancelou. */
export async function transcribe(ranges: SpeechRange[], media: MediaItem[], language: string | null, progress: (share: number) => void): Promise<Heard | null> {
  if (stop) throw new Error("Já há uma transcrição em andamento.");
  let cancelled = false, giveUp: (error: Error) => void = () => undefined;
  const broken = new Promise<never>((_, reject) => { giveUp = reject; });
  broken.catch(() => undefined);
  stop = () => { cancelled = true; giveUp(new Error("cancelado")); };
  const worker = new Worker(new URL("./speechWorker.ts", import.meta.url), { type: "module" });
  try {
    let answer: (reply: SpeechReply) => void = () => undefined, listening: (seconds: number) => void = () => undefined;
    worker.onmessage = (event: MessageEvent<SpeechReply>) => {
      const reply = event.data;
      if (reply.type === "progress") listening(reply.seconds);
      else if (reply.type === "error") giveUp(new Error(reply.message));
      else answer(reply);
    };
    worker.onerror = (event) => giveUp(new Error(event.message || "A transcrição parou de funcionar."));
    const ask = (message: SpeechRequest, transfer: ArrayBuffer[]) => Promise.race([broken, new Promise<SpeechReply>((resolve) => { answer = resolve; worker.postMessage(message, transfer); })]);
    const read = (name: string) => Promise.race([broken, invoke<ArrayBuffer>("speech_read", { name })]);
    const json = async (name: string) => JSON.parse(new TextDecoder().decode(await read(name)));
    const [config, generation, vocab] = await Promise.all([json("config.json"), json("generation.json"), json("vocab.json")]);
    const encoder = await read("encoder.onnx"), decoder = await read("decoder.onnx");
    await ask({ type: "start", model: { encoder, decoder, config, generation, vocab } }, [encoder, decoder]);

    const total = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
    const words = new Map<string, SpeechWord[]>();
    let done = 0, spoken = language;
    for (const range of ranges) {
      const item = media.find((entry) => entry.id === range.mediaId);
      if (!item?.path) throw new Error("A mídia não foi encontrada.");
      const bytes = await Promise.race([broken, invoke<ArrayBuffer>("speech_audio", { ffmpeg: localStorage.getItem(FFMPEG_KEY) || null, path: item.path, start: range.start, duration: range.end - range.start })]);
      const samples = Float32Array.from(new Int16Array(bytes), (value) => value / 32768);
      if (samples.length > SPEECH_RATE / 5) {
        listening = (seconds) => progress((done + seconds) / total);
        const reply = await ask({ type: "transcribe", samples, language: spoken }, [samples.buffer]);
        if (reply.type === "words") {
          spoken ||= reply.language || null;
          words.set(range.mediaId, [...words.get(range.mediaId) ?? [], ...reply.words.map((word) => ({ ...word, start: word.start + range.start, end: word.end + range.start }))]);
        }
      }
      done += range.end - range.start;
      progress(done / total);
    }
    return { words, language: spoken ?? "" };
  } catch (error) {
    if (cancelled) return null;
    throw error;
  } finally {
    worker.terminate(); // libera a memória da placa de vídeo
    stop = null;
  }
}
