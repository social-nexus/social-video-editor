import type { TimelineClip, Track, TrackKind } from "../types";
import { roundTime } from "./time";
import { clipEnd } from "./timeline";
import { freeBounds, newTrack, overwriteRange } from "./tracks";

/** Edição de vários clipes de uma vez (seleção múltipla). Tudo aqui é puro: recebe e devolve listas de clipes. */

/** Ctrl + clique: põe ou tira um clipe da seleção. */
export const toggleSelected = (selection: string[], id: string) =>
  selection.includes(id) ? selection.filter((entry) => entry !== id) : [...selection, id];

/**
 * Shift + clique: tudo entre os dois clipes, no tempo e nas trilhas (`trackOrder` = de cima para baixo).
 * O clipe de partida fica por último na lista: o próximo Shift + clique parte dele de novo.
 */
export function rangeSelection(anchor: TimelineClip, target: TimelineClip, clips: TimelineClip[], trackOrder: string[]): string[] {
  const start = Math.min(anchor.start, target.start), end = Math.max(clipEnd(anchor), clipEnd(target));
  const rows = [trackOrder.indexOf(anchor.trackId), trackOrder.indexOf(target.trackId)].sort((a, b) => a - b);
  const inside = clips.filter((clip) => {
    const row = trackOrder.indexOf(clip.trackId);
    return row >= rows[0] && row <= rows[1] && clip.start < end - 1e-6 && clipEnd(clip) > start + 1e-6;
  });
  return [...inside.filter((clip) => clip.id !== anchor.id).map((clip) => clip.id), anchor.id];
}

/**
 * Quantas trilhas o grupo pode subir ou descer: o pedido, ou o mais perto dele em que todos os clipes desse tipo
 * caem numa trilha que existe e não está travada.
 */
export function groupTrackOffset(group: TimelineClip[], tracks: Track[], kind: TrackKind, wanted: number): number {
  const sameKind = tracks.filter((track) => track.kind === kind);
  const rows = group.map((clip) => sameKind.findIndex((track) => track.id === clip.trackId)).filter((row) => row >= 0);
  const fits = (offset: number) => rows.every((row) => sameKind[row + offset] && !sameKind[row + offset].locked);
  for (let offset = wanted; offset !== 0; offset -= Math.sign(offset)) if (fits(offset)) return offset;
  return 0;
}

/** O grupo deslocado no tempo (sem passar do 0) e, para os clipes do tipo dado, `offset` trilhas. */
export function shiftGroup(group: TimelineClip[], tracks: Track[], delta: number, kind: TrackKind, offset: number): TimelineClip[] {
  const time = Math.max(delta, -Math.min(...group.map((clip) => clip.start)));
  const sameKind = tracks.filter((track) => track.kind === kind);
  return group.map((clip) => {
    const row = sameKind.findIndex((track) => track.id === clip.trackId);
    return { ...clip, start: roundTime(clip.start + time), trackId: row >= 0 ? sameKind[row + offset]?.id ?? clip.trackId : clip.trackId };
  });
}

/** Coloca os clipes nas trilhas deles, sobrescrevendo o que houver embaixo (menos eles mesmos). `touched` = quantos foram afetados. */
export function placeClips(current: TimelineClip[], placed: TimelineClip[], hasSource: (clip: TimelineClip) => boolean): { clips: TimelineClip[]; touched: number } {
  const ids = new Set(placed.map((clip) => clip.id));
  const others = current.filter((clip) => !ids.has(clip.id));
  const touched = others.filter((other) => placed.some((clip) => clip.trackId === other.trackId && other.start < clipEnd(clip) - 1e-6 && clipEnd(other) > clip.start + 1e-6)).length;
  const cleared = placed.reduce((clips, clip) => overwriteRange(clips, clip.trackId, clip.start, clipEnd(clip), hasSource), others);
  return { clips: [...cleared, ...placed], touched };
}

/** Remove os clipes; em cascata, os seguintes de cada trilha voltam e fecham os buracos. */
export function removeClips(clips: TimelineClip[], ids: Set<string>, ripple: boolean): TimelineClip[] {
  const removed = clips.filter((clip) => ids.has(clip.id));
  if (!removed.length) return clips;
  return clips.filter((clip) => !ids.has(clip.id)).map((clip) => {
    if (!ripple) return clip;
    const back = removed.filter((gone) => gone.trackId === clip.trackId && clip.start >= clipEnd(gone) - 0.001).reduce((sum, gone) => sum + gone.duration, 0);
    return back ? { ...clip, start: roundTime(Math.max(0, clip.start - back)) } : clip;
  });
}

/** Quanto o grupo pode andar na direção de `delta` até o primeiro encostar num vizinho de fora. */
export function nudgeRoom(clips: TimelineClip[], ids: Set<string>, delta: number): number {
  const others = clips.filter((clip) => !ids.has(clip.id));
  return clips.filter((clip) => ids.has(clip.id)).reduce((room, clip) => {
    const { minStart, maxEnd } = freeBounds(clip, others);
    return delta < 0 ? Math.max(room, Math.min(0, minStart - clip.start)) : Math.min(room, Math.max(0, maxEnd - clipEnd(clip)));
  }, delta);
}

/**
 * Cópias para colar em `at` (o primeiro clipe começa ali; os outros mantêm a distância dele). Cada trilha de origem vai
 * para ela mesma; se sumiu ou está travada, para outra livre do mesmo tipo, ou para uma trilha nova.
 */
export function pasteCopies(copied: { clip: TimelineClip; kind: TrackKind }[], tracks: Track[], at: number, newId: () => string = () => crypto.randomUUID()): { tracks: Track[]; clips: TimelineClip[] } {
  const first = Math.min(...copied.map(({ clip }) => clip.start));
  const target = new Map<string, string>();
  let next = tracks;
  const free = (track: Track | undefined, kind: TrackKind) => track && track.kind === kind && !track.locked;
  for (const { clip, kind } of copied) if (free(tracks.find((track) => track.id === clip.trackId), kind)) target.set(clip.trackId, clip.trackId);
  for (const { clip, kind } of copied) {
    if (target.has(clip.trackId)) continue;
    const used = new Set(target.values());
    let track = next.find((entry) => free(entry, kind) && !used.has(entry.id));
    if (!track) { track = newTrack(kind, newId()); next = [...next, track]; }
    target.set(clip.trackId, track.id);
  }
  return { tracks: next, clips: copied.map(({ clip }) => ({ ...clip, id: newId(), trackId: target.get(clip.trackId)!, start: roundTime(Math.max(0, at) + clip.start - first) })) };
}

// ---- Grupos ---------------------------------------------------------------------

/** Grupos de verdade: com dois clipes ou mais (o que sobra sozinho está solto). */
export function activeGroups(clips: TimelineClip[]): Set<string> {
  const seen = new Set<string>(), active = new Set<string>();
  for (const { group } of clips) if (group) (seen.has(group) ? active : seen).add(group);
  return active;
}

/** Completa a seleção com o resto dos grupos dela (a ordem dada fica no fim: o último continua sendo o de partida). */
export function expandGroups(ids: string[], clips: TimelineClip[]): string[] {
  const chosen = new Set(ids);
  const groups = new Set(clips.filter((clip) => clip.group && chosen.has(clip.id)).map((clip) => clip.group));
  return [...clips.filter((clip) => clip.group && groups.has(clip.group) && !chosen.has(clip.id)).map((clip) => clip.id), ...ids];
}

/** Ctrl + clique num clipe: põe ou tira o grupo inteiro dele. */
export function toggleGroup(selection: string[], id: string, clips: TimelineClip[]): string[] {
  const members = expandGroups([id], clips);
  const rest = selection.filter((entry) => !members.includes(entry));
  return selection.includes(id) ? rest : [...rest, ...members];
}

export const groupClips = (clips: TimelineClip[], ids: Set<string>, group: string): TimelineClip[] =>
  clips.map((clip) => ids.has(clip.id) ? { ...clip, group } : clip);

/** Desfaz por inteiro os grupos dos clipes dados. */
export function ungroupClips(clips: TimelineClip[], ids: Set<string>): TimelineClip[] {
  const groups = new Set(clips.filter((clip) => clip.group && ids.has(clip.id)).map((clip) => clip.group));
  return clips.map((clip) => {
    if (!clip.group || !groups.has(clip.group)) return clip;
    const { group: _group, ...rest } = clip;
    return rest;
  });
}

/** Cópias formam grupos próprios, separados dos originais; quem foi copiado sem o resto do grupo fica solto. */
export function renewGroups(copies: TimelineClip[], newId: () => string = () => crypto.randomUUID()): TimelineClip[] {
  const active = activeGroups(copies);
  const names = new Map([...active].map((group) => [group, newId()]));
  return copies.map((clip) => {
    if (!clip.group) return clip;
    const { group, ...rest } = clip;
    return names.has(group) ? { ...rest, group: names.get(group)! } : rest;
  });
}

/** Depois de dividir em `at`: nos grupos divididos, o que vem depois do corte vira um grupo separado. `added` = segundas partes. */
export function regroupAfterSplit(clips: TimelineClip[], added: Set<string>, at: number, newId: () => string = () => crypto.randomUUID()): TimelineClip[] {
  const names = new Map<string, string>();
  for (const clip of clips) if (clip.group && added.has(clip.id) && !names.has(clip.group)) names.set(clip.group, newId());
  return clips.map((clip) => clip.group && names.has(clip.group) && clip.start >= at - 1e-3 ? { ...clip, group: names.get(clip.group)! } : clip);
}
