import { useEffect, useSyncExternalStore } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MediaItem, TimelineClip, TimelineState } from "../types";
import { FFMPEG_KEY } from "./settings";
import { voiceKey, wantedVoices, type VoiceKey } from "./voice";

/**
 * Melhorar voz: cuida das cópias do som (uma por mídia e força, na pasta do app). Quem liga a opção num clipe não
 * espera: a cópia é feita em segundo plano, uma por vez, e até ficar pronta toca o som original.
 */
const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const voiceAvailable = inTauri;

type Store = { files: Map<string, string>; failed: Map<string, string>; job: { key: string; done: number } | null };
let store: Store = { files: new Map(), failed: new Map(), job: null };
const listeners = new Set<() => void>();
const update = (change: Partial<Store>) => { store = { ...store, ...change }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useVoices = () => useSyncExternalStore(subscribe, () => store);

const pending = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();
let listening = false;

/** Caminho da cópia melhorada (faz se ainda não existe). */
function ensureVoice({ path, level }: VoiceKey): Promise<string> {
  const key = voiceKey(path, level);
  const running = pending.get(key);
  if (running) return running;
  if (!listening) {
    listening = true;
    void listen<number>("voice-progress", (event) => { if (store.job) update({ job: { ...store.job, done: event.payload } }); });
  }
  const task = queue.then(async () => {
    const [ready] = await invoke<(string | null)[]>("voice_files", { items: [[path, level]] });
    if (!ready) update({ job: { key, done: 0 } });
    const file = ready ?? await invoke<string>("voice_make", { ffmpeg: localStorage.getItem(FFMPEG_KEY) || null, path, level });
    const failed = new Map(store.failed);
    failed.delete(key);
    update({ files: new Map(store.files).set(key, file), failed });
    return file;
  });
  pending.set(key, task);
  queue = task.catch((error) => { update({ failed: new Map(store.failed).set(key, String(error?.message ?? error)) }); })
    .finally(() => { pending.delete(key); if (store.job?.key === key) update({ job: null }); });
  return task;
}

/** Janela principal: prepara o que a timeline pede (também ao abrir um projeto ou desfazer). Falhas não se repetem sozinhas. */
export function useVoicePreparation(state: TimelineState, media: MediaItem[]) {
  const wanted = inTauri() ? wantedVoices(state, media) : [];
  const key = wanted.map(({ path, level }) => voiceKey(path, level)).join("\n");
  useEffect(() => {
    for (const voice of wanted) {
      const id = voiceKey(voice.path, voice.level);
      if (!store.files.has(id) && !store.failed.has(id)) void ensureVoice(voice).catch(() => undefined);
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
export const retryVoice = (path: string, level: VoiceKey["level"]) => void ensureVoice({ path, level }).catch(() => undefined);

/** Endereço do som melhorado do clipe para a prévia (undefined = toca o original). */
export function voiceUrl(files: Map<string, string>, clip: TimelineClip, item: MediaItem | null | undefined): string | undefined {
  const file = clip.voice && !clip.text && item?.path ? files.get(voiceKey(item.path, clip.voice)) : undefined;
  return file && convertFileSrc(file);
}

/** Exportação: confere os arquivos de novo (podem ter sido apagados ou a mídia mudou) e faz os que faltam. */
export async function prepareVoices(state: TimelineState, media: MediaItem[]): Promise<Map<string, string>> {
  const voices = new Map<string, string>();
  if (!inTauri()) return voices;
  for (const voice of wantedVoices(state, media)) voices.set(voiceKey(voice.path, voice.level), await ensureVoice(voice));
  return voices;
}
