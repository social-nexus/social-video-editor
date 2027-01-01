import type { TimelineClip } from "../types";
import { clipEnd, clipSpeed } from "./timeline";
import { outgoingTransition } from "./transitions";

/** Sequências de pedaços colados da mesma mídia (o que sobra de um corte de silêncio): uma leitura só do arquivo para todos. */

const JOIN = 0.002;

/**
 * Prévia: id do primeiro pedaço da sequência de cada clipe. Serve de chave do <video>/<audio>:
 * no corte seco o mesmo elemento só muda de posição, sem recarregar (e sem piscar).
 */
export function runIds(clips: TimelineClip[]): Map<string, string> {
  const ids = new Map<string, string>();
  const last = new Map<string, TimelineClip>();
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const before = last.get(clip.trackId);
    const joined = before && !clip.text && !before.text && clip.mediaId === before.mediaId && !clip.transition && Math.abs(clipEnd(before) - clip.start) < JOIN;
    ids.set(clip.id, joined ? ids.get(before.id)! : clip.id);
    last.set(clip.trackId, clip);
  }
  return ids;
}

/** Pedaço da mídia dentro da entrada: de `from` a `to`, em segundos a partir do começo do primeiro. */
export type RunPiece = { from: number; to: number };
export type ClipRun = { clip: TimelineClip; pieces: RunPiece[] | null };

/** Trecho pulado maior que isso: vale mais abrir o arquivo de novo do que ler tudo. */
const MAX_SKIP = 20;
const MAX_PIECES = 150;

/** Tudo que precisa ser igual para dois pedaços passarem pelos mesmos filtros. */
const looks = (clip: TimelineClip) => JSON.stringify(Object.entries({ ...clip, id: 0, start: 0, duration: 0, inPoint: 0, group: 0, fadeIn: 0, fadeOut: 0 })
  .filter(([, value]) => value !== undefined).sort(([a], [b]) => a < b ? -1 : 1));
/** Efeitos que contam o tempo a partir do começo de cada clipe. */
const timed = (clip: TimelineClip) => Boolean(clip.text || clip.motion || clip.animIn || clip.animOut || clip.loop || clip.matte || clip.transition || clip.keys);

/** Exportação: junta pedaços vizinhos (clipes já em ordem de trilha e tempo) que podem sair de uma entrada só. */
export function joinRuns(clips: TimelineClip[], all: TimelineClip[], canJoin: (clip: TimelineClip) => boolean): ClipRun[] {
  const runs: ClipRun[] = [];
  let last: TimelineClip | null = null;
  for (const clip of clips) {
    const run = runs[runs.length - 1];
    const speed = clipSpeed(clip);
    const skip = last ? clip.inPoint - (last.inPoint + last.duration * speed) : 0;
    if (run && last && canJoin(clip) && last.trackId === clip.trackId && Math.abs(clipEnd(last) - clip.start) < JOIN && skip > -JOIN && skip < MAX_SKIP
      && !timed(clip) && !timed(last) && !last.fadeOut && !clip.fadeIn && !outgoingTransition(clip, all) && (run.pieces?.length ?? 1) < MAX_PIECES && looks(clip) === looks(last)) {
      const from = clip.inPoint - run.clip.inPoint;
      run.pieces ??= [{ from: 0, to: last.duration * speed }];
      run.pieces.push({ from: Math.max(from, run.pieces[run.pieces.length - 1].to), to: from + clip.duration * speed });
      run.clip = { ...run.clip, duration: clipEnd(clip) - run.clip.start, fadeOut: clip.fadeOut };
    } else runs.push({ clip, pieces: null });
    last = clip;
  }
  return runs;
}

/** Soma com parênteses aos pares: o ffmpeg recusa contas com mais de 100 termos em fila. */
export const sumExpr = (terms: string[]): string => terms.length < 3 ? terms.join("+") || "0"
  : `(${sumExpr(terms.slice(0, terms.length >> 1))})+(${sumExpr(terms.slice(terms.length >> 1))})`;
