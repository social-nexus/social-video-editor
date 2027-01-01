import type { ClipKeys, ClipPlacement, Keyframe, KeyChannel, KeyCurve, TimelineClip } from "../types";
import { roundTime } from "./time";

/**
 * Keyframes: o valor de um ajuste em instantes escolhidos do clipe; entre dois deles, o valor anda pela curva do primeiro.
 * Os tempos são segundos a partir do começo do clipe. Os que ficam fora dele (clipe aparado ou dividido) continuam
 * guardados: o movimento não muda no corte e volta inteiro se o clipe for esticado de novo.
 * Antes do primeiro e depois do último, vale o valor deles.
 */
export const KEY_CHANNELS: { id: KeyChannel; label: string }[] = [
  { id: "position", label: "Posição" },
  { id: "scale", label: "Tamanho" },
  { id: "rotation", label: "Rotação" },
  { id: "opacity", label: "Opacidade" },
  { id: "volume", label: "Volume" },
];
export const PLACEMENT_CHANNELS: KeyChannel[] = ["position", "scale", "rotation"];

/** Dois keyframes mais perto que isso são o mesmo (menos de um quadro). */
export const SAME_KEY = 0.015;

const LIMITS: Record<KeyChannel, [number, number]> = { position: [-2, 2], scale: [0.05, 5], rotation: [-3600, 3600], opacity: [0, 1], volume: [0, 1] };
const DIGITS: Record<KeyChannel, number> = { position: 4, scale: 4, rotation: 2, opacity: 3, volume: 3 };
const clamp = (value: number, [min, max]: [number, number]) => Math.min(max, Math.max(min, value));
const cleanValues = (channel: KeyChannel, values: number[]) =>
  values.map((value) => { const f = 10 ** DIGITS[channel]; return Math.round(clamp(value, LIMITS[channel]) * f) / f + 0; });

// ---- Curvas -----------------------------------------------------------------------

/** Curvas prontas (pontos de controle de uma Bézier, como no CSS). "hold" fica parado e pula no próximo. */
export const CURVES: { id: string; label: string; curve: KeyCurve }[] = [
  { id: "smooth", label: "Suave", curve: [0.42, 0, 0.58, 1] },
  { id: "linear", label: "Constante", curve: [0, 0, 1, 1] },
  { id: "in", label: "Começa devagar", curve: [0.55, 0, 1, 0.45] },
  { id: "out", label: "Termina devagar", curve: [0, 0.55, 0.45, 1] },
  { id: "strong", label: "Suave forte", curve: [0.85, 0, 0.15, 1] },
  { id: "back", label: "Passa do ponto e volta", curve: [0.34, 1.56, 0.64, 1] },
  { id: "hold", label: "Parado, depois pula", curve: "hold" },
];
export const DEFAULT_CURVE: KeyCurve = [0.42, 0, 0.58, 1];

export const sameCurve = (a: KeyCurve, b: KeyCurve) => a === b || (a !== "hold" && b !== "hold" && a.every((value, i) => Math.abs(value - b[i]) < 1e-6));
const isLinear = (curve: KeyCurve) => curve !== "hold" && curve[0] === curve[1] && curve[2] === curve[3];

export function cleanCurve(curve: KeyCurve): KeyCurve {
  if (curve === "hold") return "hold";
  const round = (value: number) => Math.round(value * 100) / 100;
  const [x1, y1, x2, y2] = curve;
  return [round(clamp(x1, [0, 1])), round(clamp(y1, [-1, 2])), round(clamp(x2, [0, 1])), round(clamp(y2, [-1, 2]))];
}

/** Quanto do caminho já foi andado (0 = no primeiro, 1 = no segundo) na fração `u` do tempo. */
export function curveAt(curve: KeyCurve, u: number): number {
  if (curve === "hold") return u >= 1 ? 1 : 0;
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (isLinear(curve)) return u;
  const [x1, y1, x2, y2] = curve;
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  // x(s) só cresce (x1 e x2 ficam entre 0 e 1): busca por metades.
  let low = 0, high = 1;
  for (let i = 0; i < 30; i++) { const middle = (low + high) / 2; if (at(x1, x2, middle) < u) low = middle; else high = middle; }
  return at(y1, y2, (low + high) / 2);
}

// ---- Valores ------------------------------------------------------------------------

export const keysOf = (clip: Pick<TimelineClip, "keys">, channel: KeyChannel): Keyframe[] => clip.keys?.[channel] ?? [];
export const hasKeys = (clip: Pick<TimelineClip, "keys">, channels: KeyChannel[] = KEY_CHANNELS.map((entry) => entry.id)) => channels.some((channel) => keysOf(clip, channel).length > 0);

/** Valor de um keyframe a outro no instante `t`. */
export function valueAt(channel: KeyChannel, keys: Keyframe[], t: number): number[] {
  if (t <= keys[0].t) return keys[0].v;
  const next = keys.findIndex((key) => key.t > t);
  if (next < 0) return keys[keys.length - 1].v;
  const a = keys[next - 1], b = keys[next];
  const p = curveAt(a.c, (t - a.t) / (b.t - a.t));
  return a.v.map((value, i) => clamp(value + (b.v[i] - value) * p, LIMITS[channel]));
}

type Placed = Pick<TimelineClip, "placement" | "keys">;
type Valued = Pick<TimelineClip, "placement" | "keys" | "opacity" | "volume">;
const CENTER: ClipPlacement = { x: 0, y: 0, scale: 1, rotation: 0 };

/** Valor fixo do ajuste (sem keyframes). */
function staticValue(clip: Valued, channel: KeyChannel): number[] {
  const p = clip.placement ?? CENTER;
  switch (channel) {
    case "position": return [p.x, p.y];
    case "scale": return [p.scale];
    case "rotation": return [p.rotation];
    case "opacity": return [clip.opacity ?? 1];
    case "volume": return [clip.volume ?? 1];
  }
}

/** Valor do ajuste `t` segundos depois do começo do clipe. */
export function channelAt(clip: Valued, channel: KeyChannel, t: number): number[] {
  const keys = keysOf(clip, channel);
  return keys.length ? valueAt(channel, keys, t) : staticValue(clip, channel);
}

/** Posição, tamanho e rotação `t` segundos depois do começo do clipe. */
export function placementAt(clip: Placed, t: number): ClipPlacement {
  if (!hasKeys(clip, PLACEMENT_CHANNELS)) return clip.placement ?? CENTER;
  const [x, y] = channelAt(clip, "position", t);
  return { x, y, scale: channelAt(clip, "scale", t)[0], rotation: channelAt(clip, "rotation", t)[0] };
}

export const opacityAt = (clip: Pick<TimelineClip, "opacity" | "keys">, t: number) => channelAt(clip, "opacity", t)[0];
/** Só a parte dos keyframes: o volume do clipe (ou o mudo) multiplica por fora. */
export const volumeKeysAt = (clip: Pick<TimelineClip, "keys">, t: number) => { const keys = keysOf(clip, "volume"); return keys.length ? valueAt("volume", keys, t)[0] : 1; };

/** Maior tamanho a que o clipe chega (o texto é desenhado nesse tamanho, para ficar nítido). */
export function largestScale(clip: Placed): number {
  const keys = keysOf(clip, "scale");
  if (!keys.length) return clip.placement?.scale ?? 1;
  return Math.max(...linearPieces("scale", keys, 0).flatMap((piece) => [piece.a, piece.b]));
}

// ---- Edição --------------------------------------------------------------------------

function withKeys(clip: TimelineClip, channel: KeyChannel, keys: Keyframe[]): TimelineClip {
  const all: ClipKeys = { ...clip.keys };
  if (keys.length) all[channel] = keys; else delete all[channel];
  const next = { ...clip };
  if (Object.keys(all).length) next.keys = all; else delete next.keys;
  return next;
}

function withStatic(clip: TimelineClip, channel: KeyChannel, values: number[]): TimelineClip {
  const next = { ...clip };
  if (channel === "opacity" || channel === "volume") {
    if (values[0] === 1) delete next[channel]; else next[channel] = values[0];
    return next;
  }
  const p = { ...(clip.placement ?? CENTER) };
  if (channel === "position") [p.x, p.y] = values;
  else if (channel === "scale") p.scale = values[0];
  else p.rotation = ((values[0] + 180) % 360 + 360) % 360 - 180 || 0;
  if (p.rotation === -180) p.rotation = 180;
  if (p.x === 0 && p.y === 0 && p.scale === 1 && p.rotation === 0) delete next.placement; else next.placement = p;
  return next;
}

export const keyAt = (clip: Pick<TimelineClip, "keys">, channel: KeyChannel, t: number) => keysOf(clip, channel).find((key) => Math.abs(key.t - t) < SAME_KEY);

/** Põe (ou troca) o keyframe do instante `t`. O novo usa a curva do anterior. */
function putKey(clip: TimelineClip, channel: KeyChannel, t: number, values: number[]): TimelineClip {
  const keys = keysOf(clip, channel), old = keyAt(clip, channel, t), v = cleanValues(channel, values);
  if (old) return withKeys(clip, channel, keys.map((key) => key === old ? { ...key, v } : key));
  const before = [...keys].reverse().find((key) => key.t < t);
  const added: Keyframe = { t: roundTime(t), v, c: before?.c ?? DEFAULT_CURVE };
  return withKeys(clip, channel, [...keys, added].sort((a, b) => a.t - b.t));
}

/** Muda o valor: com keyframes, no instante `t` (cria um ali se não houver); sem, no clipe todo. */
export function setChannel(clip: TimelineClip, channel: KeyChannel, t: number, values: number[]): TimelineClip {
  if (keysOf(clip, channel).length) return putKey(clip, channel, t, values);
  return withStatic(clip, channel, cleanValues(channel, values));
}

/** Botão do losango: põe um keyframe com o valor daquele instante ou tira o que está ali. */
export function toggleKey(clip: TimelineClip, channel: KeyChannel, t: number): TimelineClip {
  const old = keyAt(clip, channel, t);
  if (!old) {
    const next = putKey(clip, channel, t, channelAt(clip, channel, t));
    // O volume do clipe passa para o keyframe (ele multiplica por fora).
    return channel === "volume" && !keysOf(clip, channel).length ? withStatic(next, "volume", [1]) : next;
  }
  const rest = keysOf(clip, channel).filter((key) => key !== old);
  const next = withKeys(clip, channel, rest);
  return rest.length || (channel === "volume" && clip.volume === 0) ? next : withStatic(next, channel, old.v);
}

/** Tira todos os keyframes dos ajustes dados; fica o valor do instante `t`. */
export const clearKeys = (clip: TimelineClip, channels: KeyChannel[], t: number): TimelineClip => channels.reduce((current, channel) =>
  !keysOf(current, channel).length ? current
    : channel === "volume" && current.volume === 0 ? withKeys(current, channel, [])
    : withStatic(withKeys(current, channel, []), channel, channelAt(current, channel, t)), clip);

/** Nova posição vinda do arraste na prévia: só o que mudou vira keyframe. A rotação segue pelo lado mais perto (sem dar a volta). */
export function placeClipAt(clip: TimelineClip, placement: ClipPlacement, t: number): TimelineClip {
  const now = placementAt(clip, t);
  const turn = placement.rotation + 360 * Math.round((now.rotation - placement.rotation) / 360);
  let next = clip;
  if (Math.abs(placement.x - now.x) > 1e-4 || Math.abs(placement.y - now.y) > 1e-4) next = setChannel(next, "position", t, [placement.x, placement.y]);
  if (Math.abs(placement.scale - now.scale) > 1e-4) next = setChannel(next, "scale", t, [placement.scale]);
  if (Math.abs(turn - now.rotation) > 1e-2) next = setChannel(next, "rotation", t, [turn]);
  return next;
}

/** O trecho entre dois keyframes em que está o instante `t` (null fora deles). */
export function segmentAt(keys: Keyframe[], t: number): { from: Keyframe; to: Keyframe } | null {
  for (let i = 0; i + 1 < keys.length; i++) if (t >= keys[i].t - SAME_KEY && (t < keys[i + 1].t - SAME_KEY || i + 2 === keys.length && t <= keys[i + 1].t + SAME_KEY)) return { from: keys[i], to: keys[i + 1] };
  return null;
}

/** Muda a curva que sai do keyframe `from` (ou de todos, com `from` null). */
export const setCurve = (clip: TimelineClip, channel: KeyChannel, from: Keyframe | null, curve: KeyCurve): TimelineClip =>
  withKeys(clip, channel, keysOf(clip, channel).map((key) => !from || Math.abs(key.t - from.t) < 1e-6 ? { ...key, c: cleanCurve(curve) } : key));

const mapKeys = (clip: TimelineClip, change: (keys: Keyframe[], channel: KeyChannel) => Keyframe[]): TimelineClip =>
  !clip.keys ? clip : KEY_CHANNELS.reduce((current, { id }) => keysOf(clip, id).length ? withKeys(current, id, change(keysOf(clip, id), id)) : current, clip);

/** Anda com todos os keyframes (ao cortar `-shift` segundos do começo do clipe, eles continuam no mesmo ponto da mídia). */
export const shiftKeys = (clip: TimelineClip, shift: number): TimelineClip =>
  !shift ? clip : mapKeys(clip, (keys) => keys.map((key) => ({ ...key, t: roundTime(key.t + shift) })));
/** Velocidade nova: os keyframes acompanham a mídia. */
export const stretchKeys = (clip: TimelineClip, factor: number): TimelineClip =>
  factor === 1 ? clip : mapKeys(clip, (keys) => keys.map((key) => ({ ...key, t: roundTime(key.t * factor) })));
/** Multiplica os tamanhos (o texto já vem desenhado maior). */
export const scaleSizes = (clip: TimelineClip, factor: number): TimelineClip =>
  mapKeys(clip, (keys, channel) => channel === "scale" ? keys.map((key) => ({ ...key, v: [key.v[0] * factor] })) : keys);

/** Instantes com keyframe dentro do clipe (todos os ajustes juntos). */
export function keyTimes(clip: Pick<TimelineClip, "keys" | "duration">): number[] {
  const times = KEY_CHANNELS.flatMap(({ id }) => keysOf(clip, id).map((key) => key.t)).filter((t) => t >= -1e-6 && t <= clip.duration + 1e-6).sort((a, b) => a - b);
  return times.filter((t, i) => !i || t - times[i - 1] >= SAME_KEY);
}

/** Leva os keyframes de um instante para outro (o que houver lá é trocado). */
export function moveKeys(clip: TimelineClip, from: number, to: number): TimelineClip {
  return mapKeys(clip, (keys) => {
    const moved = keys.filter((key) => Math.abs(key.t - from) < SAME_KEY);
    if (!moved.length) return keys;
    return [...keys.filter((key) => !moved.includes(key) && Math.abs(key.t - to) >= SAME_KEY), { ...moved[0], t: roundTime(to) }].sort((a, b) => a.t - b.t);
  });
}

// ---- Projeto --------------------------------------------------------------------------

/** Keyframes salvos no projeto, validados (null se não houver nenhum bom). */
export function validKeys(value: any): ClipKeys | null {
  if (!value || typeof value !== "object") return null;
  const result: ClipKeys = {};
  for (const { id } of KEY_CHANNELS) {
    if (!Array.isArray(value[id])) continue;
    const size = id === "position" ? 2 : 1;
    const keys = (value[id] as any[]).flatMap((entry): Keyframe[] => {
      const t = Number(entry?.t), v = Array.isArray(entry?.v) ? entry.v.map(Number) : [];
      if (!Number.isFinite(t) || v.length !== size || !v.every(Number.isFinite)) return [];
      const c: KeyCurve = entry.c === "hold" ? "hold" : Array.isArray(entry.c) && entry.c.length === 4 && entry.c.every((n: unknown) => typeof n === "number" && Number.isFinite(n)) ? cleanCurve(entry.c) : DEFAULT_CURVE;
      return [{ t: roundTime(t), v: cleanValues(id, v), c }];
    }).sort((a, b) => a.t - b.t).filter((key, i, list) => !i || key.t > list[i - 1].t);
    if (keys.length) result[id] = keys;
  }
  return Object.keys(result).length ? result : null;
}

export const validOpacity = (value: unknown): number | null =>
  typeof value === "number" && value >= 0 && value < 1 ? cleanValues("opacity", [value])[0] : null;

// ---- Exportação -------------------------------------------------------------------------

/** Trecho reto: de `a` (em `from`) a `b` (em `to`). */
export type LinearPiece = { from: number; to: number; a: number; b: number };
const TOLERANCE: Record<KeyChannel, number> = { position: 0.0002, scale: 0.0003, rotation: 0.03, opacity: 0.003, volume: 0.003 };

/** As curvas em trechos retos, com erro menor do que dá para ver (o ffmpeg não conhece as curvas). */
export function linearPieces(channel: KeyChannel, keys: Keyframe[], index: number): LinearPiece[] {
  const pieces: LinearPiece[] = [];
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i], b = keys[i + 1];
    if (a.c === "hold" || a.v[index] === b.v[index]) { pieces.push({ from: a.t, to: b.t, a: a.v[index], b: a.v[index] }); continue; }
    const at = (u: number) => clamp(a.v[index] + (b.v[index] - a.v[index]) * curveAt(a.c, u), LIMITS[channel]);
    const split = (u0: number, v0: number, u1: number, v1: number, depth: number) => {
      const off = (share: number) => Math.abs(at(u0 + (u1 - u0) * share) - (v0 + (v1 - v0) * share));
      // Os primeiros cortes são sempre feitos: uma curva em S passa pelo meio da reta.
      if (!isLinear(a.c) && depth < 14 && (depth < 2 || Math.max(off(0.25), off(0.5), off(0.75)) > TOLERANCE[channel])) {
        const middle = (u0 + u1) / 2, value = at(middle);
        split(u0, v0, middle, value, depth + 1);
        split(middle, value, u1, v1, depth + 1);
      } else pieces.push({ from: a.t + (b.t - a.t) * u0, to: a.t + (b.t - a.t) * u1, a: v0, b: v1 });
    };
    split(0, at(0), 1, at(1), 0);
  }
  const last = keys[keys.length - 1];
  pieces.push({ from: last.t, to: last.t, a: last.v[index], b: last.v[index] });
  return pieces;
}

const n = (value: number) => {
  const fixed = value.toFixed(6).replace(/\.?0+$/, "");
  return fixed === "-0" || fixed === "" ? "0" : fixed;
};

/** O valor em expressão do ffmpeg (`time` = segundos do clipe). Busca por metades: curta de calcular mesmo com muitos trechos. */
export function keysExpr(channel: KeyChannel, keys: Keyframe[], index = 0, time = "t"): string {
  if (keys.every((key) => key.v[index] === keys[0].v[index])) return n(keys[0].v[index]);
  const pieces = linearPieces(channel, keys, index);
  const leaf = ({ from, to, a, b }: LinearPiece) => a === b || to <= from ? n(a) : `(${n(a)}+${n((b - a) / (to - from))}*(${time}-${n(from)}))`;
  const tree = (low: number, high: number): string => {
    if (high - low === 1) return leaf(pieces[low]);
    const middle = (low + high) >> 1;
    return `if(lt(${time},${n(pieces[middle].from)}),${tree(low, middle)},${tree(middle, high)})`;
  };
  return `if(lt(${time},${n(pieces[0].from)}),${n(pieces[0].a)},${tree(0, pieces.length)})`;
}

/** Expressão do ajuste: dos keyframes, ou o valor fixo. */
export const channelExpr = (clip: Valued, channel: KeyChannel, index = 0, time = "t") =>
  keysOf(clip, channel).length ? keysExpr(channel, keysOf(clip, channel), index, time) : n(staticValue(clip, channel)[index]);

/** Instantes (dentro do clipe) em que o valor muda de direção: ligando-os com retas, o movimento é o mesmo. Nos saltos, dois instantes colados. */
export function linearTimes(clip: Pick<TimelineClip, "keys" | "duration">, channels: KeyChannel[], frame: number): number[] {
  const times = new Set([0, clip.duration]);
  for (const channel of channels) {
    const keys = keysOf(clip, channel);
    if (!keys.length) continue;
    keys.forEach((key, i) => { if (i && keys[i - 1].c === "hold") times.add(key.t - frame); });
    for (let index = 0; index < keys[0].v.length; index++) for (const piece of linearPieces(channel, keys, index)) times.add(piece.from);
  }
  return [...times].filter((t) => t >= 0 && t <= clip.duration).sort((a, b) => a - b);
}
