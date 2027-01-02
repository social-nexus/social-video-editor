import { invoke } from "@tauri-apps/api/core";
import type { CaptionStyle, MediaItem, TimelineState } from "../types";
import type { CaptionFontInfo } from "./assCaptions";
import { captionWeight, SEGOE, STATIC_FONT_FILES } from "./fonts";
import { prepareLuts } from "./lutStore";
import { prepareMattes } from "./matteStore";
import { buildRenderPlan, type ProbeInfo, type RenderPlan, type RenderSettings } from "./render";
import { prepareTextRenders, toBase64 } from "./textExport";
import { prepareVoices } from "./voiceStore";

export type RenderInput = { ffmpeg: string; state: TimelineState; media: MediaItem[]; settings: RenderSettings; duration: number; captionStyle: CaptionStyle | null; output: string };

/** O pedido que o Rust executa (exportação inteira ou um quadro só). */
export type RenderJob = { ffmpeg: string; output: string; bundledCaptionFont: boolean } & Pick<RenderPlan, "inputs" | "filter" | "outputArgs" | "fallbackArgs" | "sources" | "ass">;

// A exportação e os quadros do Assistente usam a mesma pasta temporária: um de cada vez.
let last: Promise<unknown> = Promise.resolve();
let exporting = false;
export const isExporting = () => exporting;
export const setExporting = (value: boolean) => { exporting = value; };

/** Espera quem estiver usando a pasta temporária e só então executa. */
export function exclusive<T>(run: () => Promise<T>): Promise<T> {
  const next = last.then(run, run);
  last = next.catch(() => undefined);
  return next;
}

/** Lê as mídias, desenha os textos e prepara fontes, LUTs, recortes e vozes; devolve o trabalho pronto para o ffmpeg. */
export async function prepareRender({ ffmpeg, state, media, settings, duration, captionStyle, output }: RenderInput): Promise<RenderJob> {
  const paths = [...new Set(state.clips.map((clip) => media.find((item) => item.id === clip.mediaId)?.path).filter((path): path is string => Boolean(path)))];
  const infos = await invoke<ProbeInfo[]>("probe_media", { ffmpeg, paths });
  const probes = new Map(paths.map((path, index) => [path, infos[index]]));
  // Textos: desenhados agora, no tamanho do vídeo (mesmo desenho do preview).
  const texts = await prepareTextRenders(state, settings.width, settings.height);
  // Fonte das legendas: a do editor vai sozinha numa pasta temporária (no peso certo).
  let captionFont: CaptionFontInfo | null = null;
  const fontFile = captionStyle ? STATIC_FONT_FILES[captionStyle.font]?.[captionWeight(captionStyle.font, captionStyle.weight)] : undefined;
  if (captionStyle && captionStyle.font !== SEGOE) {
    const data = fontFile ? await fetch(`/fonts/${fontFile}`).then((response) => response.arrayBuffer()).then(toBase64) : undefined;
    captionFont = await invoke<CaptionFontInfo>("caption_font", { family: captionStyle.font, data });
  }
  // LUTs: depois dos textos, que limpam a pasta temporária.
  const luts = await prepareLuts(state);
  const { mattes, missing } = await prepareMattes(state, media);
  if (missing) throw new Error(`${missing === 1 ? "1 clipe está" : `${missing} clipes estão`} com "Remover fundo" ligado, mas sem a análise deste trecho. Selecione o clipe, abra a aba Cor e clique em "Analisar" (ou desligue a opção).`);
  const voices = await prepareVoices(state, media);
  const plan = buildRenderPlan(state, media, probes, settings, duration, captionStyle, texts, captionFont, luts, mattes, voices);
  return { ffmpeg, output, bundledCaptionFont: Boolean(fontFile), inputs: plan.inputs, filter: plan.filter, outputArgs: plan.outputArgs, fallbackArgs: plan.fallbackArgs, sources: plan.sources, ass: plan.ass };
}
