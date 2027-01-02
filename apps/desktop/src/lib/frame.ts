import { invoke } from "@tauri-apps/api/core";
import type { CaptionStyle, MediaItem, TimelineClip, TimelineState } from "../types";
import { exclusive, isExporting, prepareRender } from "./exportPrep";
import { outputSize } from "./render";
import { FFMPEG_KEY } from "./settings";
import { roundTime } from "./time";
import { clipEnd, sourceDurationOf, splitClip } from "./timeline";
import { previousAdjacent } from "./transitions";

/** Lado menor da imagem que o Assistente recebe (dá para ler os textos e pesa pouco). */
const FRAME_SIDE = 480;
/** Folga antes do instante: cobre a entrada (até 3 s) e a transição de quem começa no corte. */
const MARGIN = 0.5, LONG = 4;

/**
 * Só o que aparece no instante `at`, com o tempo começando perto dele: o ffmpeg não precisa ler o vídeo desde o começo.
 * Devolve o pedaço da timeline e o mesmo instante dentro dele.
 */
export function sliceAt(state: TimelineState, media: MediaItem[], at: number): { state: TimelineState; at: number; duration: number } {
  const wanted = new Map<string, TimelineClip>();
  for (const clip of state.clips) {
    if (clip.start > at + 1e-6 || clipEnd(clip) <= at + 1e-6) continue;
    wanted.set(clip.id, clip);
    const before = clip.transition && at < clip.start + clip.transition.duration ? previousAdjacent(clip, state.clips) : null;
    if (before) wanted.set(before.id, before);
  }
  const clips = [...wanted.values()].map((clip) => {
    // Clipe longo: fica só o fim dele. Os efeitos que repetem contam do começo, e texto não pesa: esses ficam inteiros.
    const cut = Math.min(at, clipEnd(clip)) - MARGIN;
    if (clip.text || clip.loop || cut - clip.start < LONG) return clip;
    const source = sourceDurationOf(media.find((item) => item.id === clip.mediaId));
    return splitClip(clip, cut, clip.id, source !== null)?.[1] ?? clip;
  });
  const captions = state.captions.filter((caption) => caption.start <= at && caption.end > at);
  const from = Math.min(at, ...clips.map((clip) => clip.start), ...captions.map((caption) => caption.start));
  return {
    at: roundTime(at - from),
    // Até o fim de tudo: cortar antes encolheria os movimentos, que contam a duração do clipe. O ffmpeg para no quadro pedido.
    duration: roundTime(Math.max(at + 0.2, ...clips.map(clipEnd), ...captions.map((caption) => caption.end)) - from),
    state: {
      tracks: state.tracks.map((track) => ({ ...track, muted: true })),
      clips: clips.map((clip) => ({ ...clip, start: roundTime(clip.start - from) })),
      captions: captions.map((caption) => ({ ...caption, start: roundTime(caption.start - from), end: roundTime(caption.end - from) })),
    },
  };
}

/** O vídeo pronto no instante `at`, em JPEG (base64), feito pelo mesmo caminho da exportação. */
export function frameAt(project: { state: TimelineState; media: MediaItem[]; ratio: string; captionStyle: CaptionStyle }, at: number): Promise<string> {
  return exclusive(async () => {
    if (isExporting()) throw new Error("Há uma exportação em andamento. Tente de novo quando ela acabar.");
    const slice = sliceAt(project.state, project.media, at);
    const job = await prepareRender({
      ffmpeg: localStorage.getItem(FFMPEG_KEY) || "ffmpeg", state: slice.state, media: project.media, duration: slice.duration, output: "",
      settings: { ...outputSize(project.ratio, FRAME_SIDE), fps: 30, crf: 23, preset: "veryfast" },
      captionStyle: slice.state.captions.length && project.captionStyle.visible ? project.captionStyle : null,
    });
    return invoke<string>("render_frame", { job, seconds: slice.at });
  });
}
