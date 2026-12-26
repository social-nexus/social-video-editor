import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { ClipLut, TimelineClip, TimelineState } from "../types";
import { lutName, parseCube, toCube, type Lut } from "./lut";
import { toBase64 } from "./textExport";

const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const cache = new Map<string, Promise<Lut>>();

/** LUT de um arquivo (lido uma vez). Falhou: tenta de novo na próxima. */
export function loadLut(path: string): Promise<Lut> {
  let pending = cache.get(path);
  if (!pending) {
    pending = inTauri() ? invoke<string>("read_text_file", { path }).then(parseCube) : Promise.reject(new Error("Escolha o arquivo do LUT de novo."));
    pending.catch(() => cache.delete(path));
    cache.set(path, pending);
  }
  return pending;
}

// ---- LUTs usados antes (para repetir em outros clipes e projetos) ---------------
const RECENT_KEY = "sve.luts";
export type RecentLut = Pick<ClipLut, "path" | "name">;

export function recentLuts(): RecentLut[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((entry) => typeof entry?.path === "string" && typeof entry?.name === "string") : [];
  } catch { return []; }
}
function saveRecent(list: RecentLut[]) { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12))); }
const rememberLut = (lut: RecentLut) => saveRecent([lut, ...recentLuts().filter((entry) => entry.path !== lut.path)]);
export const forgetLut = (path: string) => saveRecent(recentLuts().filter((entry) => entry.path !== path));

/** Abre a escolha do arquivo, confere se é um .cube válido e devolve. null = cancelado. */
export async function pickLut(): Promise<RecentLut | null> {
  let path: string;
  if (inTauri()) {
    const picked = await open({ multiple: false, directory: false, title: "Escolher um LUT", filters: [{ name: "LUT de cor (.cube)", extensions: ["cube"] }] });
    if (typeof picked !== "string") return null;
    path = picked;
    cache.delete(path); // escolheu de novo: pode ter mudado no disco
  } else {
    const file = await new Promise<File | null>((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".cube";
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.oncancel = () => resolve(null);
      input.click();
    });
    if (!file) return null;
    path = file.name;
    const text = await file.text();
    cache.set(path, new Promise((resolve) => resolve(parseCube(text))));
    cache.get(path)!.catch(() => cache.delete(path));
  }
  await loadLut(path);
  const lut = { path, name: lutName(path) };
  rememberLut(lut);
  return lut;
}

/** LUTs prontos para o preview, por caminho (os que não abriram ficam de fora). */
export function useLuts(clips: TimelineClip[]): Map<string, Lut> {
  const [loaded, setLoaded] = useState<Map<string, Lut>>(new Map());
  const paths = [...new Set(clips.flatMap((clip) => clip.lut && !clip.text ? [clip.lut.path] : []))];
  useEffect(() => {
    let alive = true;
    for (const path of paths) loadLut(path)
      .then((lut) => { if (alive) setLoaded((current) => current.get(path) === lut ? current : new Map(current).set(path, lut)); })
      .catch((error) => console.warn("LUT: não foi possível ler o arquivo", error));
    return () => { alive = false; };
  }, [paths.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  return loaded;
}

/**
 * Grava os LUTs usados na pasta temporária da exportação (já com a intensidade) e devolve o arquivo de cada clipe.
 * Arquivo que sumiu interrompe a exportação: melhor avisar do que sair com a cor errada.
 */
export async function prepareLuts(state: TimelineState): Promise<Map<string, string>> {
  const visible = new Set(state.tracks.filter((track) => track.kind === "video" && !track.hidden).map((track) => track.id));
  const files = new Map<string, string>(); // caminho + intensidade → arquivo gravado
  const byClip = new Map<string, string>();
  for (const clip of state.clips) {
    if (!clip.lut || clip.text || clip.lut.strength <= 0 || !visible.has(clip.trackId)) continue;
    const { path, name, strength } = clip.lut;
    const key = `${strength}|${path}`;
    if (!files.has(key)) {
      const lut = await loadLut(path).catch(() => { throw new Error(`Não foi possível abrir o LUT "${name}" (${path}). Escolha o arquivo de novo na aba Cor ou tire o LUT do clipe.`); });
      const data = toBase64(new TextEncoder().encode(toCube(lut, strength)).buffer as ArrayBuffer);
      files.set(key, await invoke<string>("write_render_file", { name: `lut_${files.size}.cube`, data }));
    }
    byClip.set(clip.id, files.get(key)!);
  }
  return byClip;
}
