import type { Caption, TimelineClip, TimelineState } from "../types";
import { MIN_CLIP_DURATION, roundTime } from "./time";
import { clipEnd, clipSpeed, splitClip } from "./timeline";

/** Corte automático de silêncio: acha as pausas no som de um clipe e tira esses trechos da timeline. */

/** Medidas de volume por segundo (igual ao loudness.rs). */
export const LEVELS_PER_SECOND = 100;
/** Som mais curto que isso no meio de uma pausa (estalo, clique) não interrompe a pausa. */
const BLIP = 0.05;

export type TimeRange = { start: number; end: number };
export type SilenceSettings = {
  /** Abaixo deste volume (dB) é silêncio. */
  threshold: number;
  /** Pausas mais curtas que isso ficam (segundos). */
  minSilence: number;
  /** Respiro que sobra em cada lado do corte (segundos). */
  padding: number;
};
export const DEFAULT_SILENCE: Omit<SilenceSettings, "threshold"> = { minSilence: 0.5, padding: 0.1 };
export const THRESHOLD_RANGE = { min: -70, max: -10 };

/** Limite inicial conforme a gravação: um pouco acima do ruído de fundo, bem abaixo da voz. */
export function suggestThreshold(levels: ArrayLike<number>): number {
  if (!levels.length) return -40;
  const sorted = Float32Array.from(levels).sort();
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
  const floor = at(0.1), voice = at(0.9);
  const middle = floor + 0.35 * (voice - floor);
  const value = Math.min(voice - 8, Math.max(voice - 35, middle));
  return Math.round(Math.min(THRESHOLD_RANGE.max, Math.max(THRESHOLD_RANGE.min, value)));
}

/** Volumes do pedaço da mídia que o clipe usa. */
export function clipLevels(levels: Float32Array, clip: Pick<TimelineClip, "inPoint" | "duration" | "speed">): Float32Array {
  const from = Math.round(clip.inPoint * LEVELS_PER_SECOND);
  return levels.subarray(from, from + Math.round(clip.duration * clipSpeed(clip) * LEVELS_PER_SECOND));
}

/** Pausas do clipe, em segundos da timeline a partir do começo dele. As durações valem como se ouve (com a velocidade). */
export function findSilences(levels: ArrayLike<number>, duration: number, speed: number, settings: SilenceSettings): TimeRange[] {
  const rate = LEVELS_PER_SECOND * speed; // medidas por segundo da timeline
  const runs: TimeRange[] = [];
  let open = -1;
  for (let index = 0; index <= levels.length; index++) {
    const quiet = index < levels.length && levels[index] < settings.threshold;
    if (quiet && open < 0) open = index;
    if (!quiet && open >= 0) {
      const last = runs[runs.length - 1];
      const run = { start: open / rate, end: index / rate };
      if (last && run.start - last.end < BLIP - 1e-9) last.end = run.end; else runs.push(run);
      open = -1;
    }
  }
  const cuts: TimeRange[] = [];
  for (const run of runs) {
    // O som pode acabar um pouco antes do clipe: a sobra também é silêncio.
    const end = run.end * rate >= levels.length - 1 ? duration : run.end;
    if (end - run.start < settings.minSilence - 1e-9) continue;
    const start = run.start <= 0 ? 0 : run.start + settings.padding;
    const stop = end >= duration ? duration : end - settings.padding;
    if (stop - start < 0.05) continue;
    const last = cuts[cuts.length - 1];
    // Um pedaço menor que o clipe mínimo não sobrevive entre dois cortes.
    if (last && start - last.end < MIN_CLIP_DURATION) last.end = roundTime(stop);
    else cuts.push({ start: start < MIN_CLIP_DURATION ? 0 : roundTime(start), end: roundTime(duration - stop < MIN_CLIP_DURATION ? duration : stop) });
  }
  return cuts;
}

export const totalOf = (ranges: TimeRange[]) => ranges.reduce((sum, range) => sum + range.end - range.start, 0);

/** Onde um instante da timeline vai parar depois de tirar os trechos. */
export function timeAfterCuts(time: number, cuts: TimeRange[]): number {
  return roundTime(cuts.reduce((result, cut) => result - Math.max(0, Math.min(time, cut.end) - cut.start), time));
}

/**
 * Clipes que precisam ser cortados junto para não perder a sincronia: os do mesmo grupo e o som separado do vídeo
 * (a mesma mídia, no mesmo tempo, em outra trilha). Inclui o próprio clipe.
 */
export function linkedClips(source: TimelineClip, clips: TimelineClip[]): TimelineClip[] {
  const offset = (clip: TimelineClip) => clip.start - clip.inPoint / clipSpeed(clip);
  return clips.filter((clip) => clip.id === source.id || (source.group && clip.group === source.group)
    || (!clip.text && clip.mediaId === source.mediaId && clip.trackId !== source.trackId && clipSpeed(clip) === clipSpeed(source)
      && Math.abs(offset(clip) - offset(source)) < 0.02 && clip.start < clipEnd(source) && clipEnd(clip) > source.start));
}

/** Pedaço [a, b] (segundos da timeline) de um clipe. */
function pieceOf(clip: TimelineClip, a: number, b: number, id: string): TimelineClip | null {
  if (b - a < MIN_CLIP_DURATION - 1e-9) return null;
  let piece: TimelineClip | null = clip;
  if (a > clip.start + 1e-6) piece = splitClip(piece, a, id, true)?.[1] ?? null;
  if (piece && b < clipEnd(piece) - 1e-6) piece = splitClip(piece, b, id, true)?.[0] ?? null;
  return piece && { ...piece, id };
}

/**
 * Tira os trechos `cuts` (em ordem, sem se cruzarem) das trilhas dadas e fecha os buracos.
 * Vídeo e áudio são divididos; imagem e texto só encurtam. Legendas e marcadores acompanham se `follow`.
 */
export function applyCuts(state: TimelineState, cuts: TimeRange[], trackIds: Set<string>, options: {
  hasSource: (clip: TimelineClip) => boolean; follow: boolean; newId?: () => string;
}): TimelineState {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const after = (time: number) => timeAfterCuts(time, cuts);
  const section = (time: number) => cuts.filter((cut) => cut.end <= time + 1e-3).length;
  const splitGroups = new Set<string>();
  const pieces = state.clips.flatMap((clip): { clip: TimelineClip; section: number }[] => {
    if (!trackIds.has(clip.trackId)) return [{ clip, section: section(clip.start) }];
    const inside = cuts.filter((cut) => cut.start < clipEnd(clip) - 1e-6 && cut.end > clip.start + 1e-6);
    if (!inside.length) return [{ clip: { ...clip, start: after(clip.start) }, section: section(clip.start) }];
    if (!options.hasSource(clip)) {
      const start = after(clip.start), duration = roundTime(after(clipEnd(clip)) - start);
      return duration < MIN_CLIP_DURATION ? [] : [{ clip: { ...clip, start, duration }, section: section(clip.start) }];
    }
    const kept: TimeRange[] = [];
    let from = clip.start;
    for (const cut of inside) { kept.push({ start: from, end: cut.start }); from = cut.end; }
    kept.push({ start: from, end: clipEnd(clip) });
    const parts = kept.flatMap(({ start, end }, index) => {
      const piece = pieceOf(clip, start, end, index === 0 ? clip.id : newId());
      return piece ? [{ clip: { ...piece, start: after(start) }, section: section(start) }] : [];
    });
    if (parts.length > 1 && clip.group) splitGroups.add(clip.group);
    return parts;
  });
  // Cada trecho que sobrou vira um grupo próprio: clicar num pedaço não seleciona a fala inteira.
  const names = new Map<string, string>();
  const clips = pieces.map(({ clip, section: index }) => {
    if (!clip.group || !splitGroups.has(clip.group)) return clip;
    const key = `${clip.group}|${index}`;
    if (!names.has(key)) names.set(key, newId());
    return { ...clip, group: names.get(key)! };
  });
  if (!options.follow) return { ...state, clips };
  const captions = state.captions.flatMap((caption): Caption[] => {
    const start = after(caption.start), end = after(caption.end);
    return end - start < 0.1 ? [] : [{ ...caption, start, end, ...(caption.words ? { words: caption.words.map((at) => after(caption.start + at) - start) } : {}) }];
  });
  return { ...state, clips, captions, ...(state.markers ? { markers: state.markers.map((marker) => ({ ...marker, time: after(marker.time) })) } : {}) };
}
