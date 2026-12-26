import type { ClipMatte } from "../types";

/** Contas da remoção de fundo com IA que não dependem do modelo nem do navegador (testáveis). */

/** O modelo (BiRefNet lite) trabalha sempre em 1024×1024; o recorte volta à proporção da mídia depois. */
export const MATTE_SIDE = 1024;

/** Um recorte já feito: um trecho de uma mídia, guardado na pasta do app (gravado pelo matte.rs). */
export type MatteInfo = {
  id: string;
  /** Mídia analisada. */
  path: string;
  /** Início do trecho na mídia (s), quadros por segundo e quantidade de quadros. */
  start: number; fps: number; frames: number;
  /** Foto: um quadro só, vale sempre. */
  still: boolean;
  /** Tamanho da mídia (já girada). */
  width: number; height: number;
  /** Arquivos do recorte: como o modelo deu e com as falhas internas preenchidas. */
  file: string; filled: string;
};

/** Quadros por segundo da análise: os do vídeo; acima de 31, uma fração (60 fps não precisa de 60 recortes). */
export const matteFps = (fps: number | null) => {
  const real = fps && Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(1, real > 31 ? real / Math.ceil(real / 31) : real);
};

const TOLERANCE = 0.15;
/** O recorte que cobre um trecho da mídia (o mais novo primeiro na lista). */
export const coveringMatte = (list: MatteInfo[], path: string | null, from: number, to: number): MatteInfo | undefined =>
  list.find((info) => info.path === path && (info.still || (info.start <= from + TOLERANCE && info.start + info.frames / info.fps >= to - TOLERANCE)));

/** Trecho a analisar: o do clipe com uma folga de 1 s dos dois lados (transições e pequenos ajustes de corte). */
export function matteRange(from: number, to: number, fps: number, mediaDuration: number | null): { first: number; frames: number } {
  const end = Math.min(to + 1, mediaDuration ?? Infinity);
  const first = Math.max(0, Math.floor((from - 1) * fps));
  return { first, frames: Math.max(1, Math.ceil(end * fps - 1e-6) - first) };
}

/** Quadro do recorte para um instante da mídia. */
export const matteIndex = (info: Pick<MatteInfo, "start" | "fps" | "frames" | "still">, time: number) =>
  info.still ? 0 : Math.min(info.frames - 1, Math.max(0, Math.round((time - info.start) * info.fps)));

const MEAN = [0.485, 0.456, 0.406], DEVIATION = [0.229, 0.224, 0.225];
/** RGB (0–255) → entrada do modelo: planos R, G, B normalizados. */
export function toModelInput(rgb: Uint8Array, out: Float32Array) {
  const n = rgb.length / 3;
  for (let channel = 0; channel < 3; channel++) {
    const scale = 1 / 255 / DEVIATION[channel], shift = MEAN[channel] / DEVIATION[channel];
    for (let i = 0, p = channel, o = channel * n; i < n; i++, p += 3) out[o + i] = rgb[p] * scale - shift;
  }
  return out;
}

/** Saída do modelo (sem limite) → recorte 0–255. */
export function toMatte(logits: Float32Array): Uint8Array {
  const out = new Uint8Array(logits.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(255 / (1 + Math.exp(-logits[i])));
  return out;
}

/** Quadro praticamente igual ao anterior (desenho parado): dá para repetir o recorte. */
export function sameFrame(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const limit = a.length * 0.00005;
  let different = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    if ((d > 8 || d < -8) && ++different > limit) return false;
  }
  return true;
}

/**
 * Tira a piscada de um quadro só: onde o anterior e o próximo concordam e o do meio destoa dos dois,
 * usa a média deles. Movimento de verdade (anterior ≠ próximo) não é tocado.
 */
export function steady(previous: Uint8Array, current: Uint8Array, next: Uint8Array): Uint8Array {
  const LIMIT = 26; // ~10% de transparência
  const out = new Uint8Array(current);
  for (let i = 0; i < out.length; i++) {
    const a = previous[i], c = current[i], b = next[i];
    if (Math.abs(a - b) < LIMIT && Math.abs(c - a) > LIMIT && Math.abs(c - b) > LIMIT) out[i] = (a + b + 1) >> 1;
  }
  return out;
}

/** Maior falha interna preenchida, em fração da imagem (olhos sim; o vão entre as pernas costuma ser maior ou aberto). */
const MAX_HOLE = 0.02;

/** Preenche as falhas pequenas cercadas pelo personagem (olhos brancos, dentes) que o modelo tomou por fundo. */
export function fillHoles(matte: Uint8Array, width: number, height: number, maxHole = MAX_HOLE): Uint8Array {
  const out = new Uint8Array(matte), n = width * height;
  const seen = new Uint8Array(n); // 1 = fundo ligado à borda da imagem; 2 = já visto
  const stack = new Int32Array(n);
  /** Junta os vizinhos abaixo do limite a partir do que está na pilha; devolve quantos e se encostou no fundo de fora. */
  const spread = (top: number, below: number, mark: number) => {
    let read = 0, touches = false;
    const visit = (i: number) => {
      if (seen[i] === 1) { if (mark !== 1) touches = true; return; }
      if (!seen[i] && out[i] < below) { seen[i] = mark; stack[top++] = i; }
    };
    while (read < top) {
      const i = stack[read++], x = i % width;
      if (x > 0) visit(i - 1);
      if (x < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i < n - width) visit(i + width);
    }
    return { size: top, touches };
  };
  let top = 0;
  const seed = (i: number) => { if (!seen[i] && out[i] < 128) { seen[i] = 1; stack[top++] = i; } };
  for (let x = 0; x < width; x++) { seed(x); seed(n - width + x); }
  for (let y = 0; y < height; y++) { seed(y * width); seed(y * width + width - 1); }
  spread(top, 128, 1);
  // Primeiro os buracos de verdade; depois o meio-tom em volta deles (sem mexer no contorno de fora).
  for (const below of [128, 250]) {
    for (let i = 0; i < n; i++) if (seen[i] === 2) seen[i] = 0;
    for (let i = 0; i < n; i++) {
      if (seen[i] || out[i] >= below) continue;
      seen[i] = 2;
      stack[0] = i;
      const { size, touches } = spread(1, below, 2);
      if (size <= maxHole * n && !(touches && below === 250)) for (let k = 0; k < size; k++) out[stack[k]] = 255;
    }
  }
  return out;
}

/** Faixa do recorte que vira 0–100%: borda > 0 aperta (come a sobra do fundo), < 0 folga. */
export function edgeRange(edge: number): { low: number; high: number } {
  const e = Math.min(1, Math.max(-1, edge));
  return e >= 0 ? { low: 0.8 * e, high: 1 } : { low: 0, high: 1 + 0.8 * e };
}

/** Tabela 0–255 do ajuste da borda (preview). */
export function edgeTable(edge: number): Uint8Array {
  const { low, high } = edgeRange(edge);
  return Uint8Array.from({ length: 256 }, (_, i) => Math.round(Math.min(1, Math.max(0, (i / 255 - low) / (high - low))) * 255));
}

/** O mesmo ajuste no ffmpeg (sobre `format=gray`); vazio = sem ajuste. */
export function edgeFilter(edge: number): string {
  const { low, high } = edgeRange(edge);
  if (low === 0 && high === 1) return "";
  return `,lut=y='clip((val/255-${low.toFixed(4)})/${(high - low).toFixed(4)},0,1)*255'`;
}

/** Junta a transparência da mídia com o recorte (RGBA e recorte em RGBA do mesmo tamanho). */
export function applyMatte(data: Uint8ClampedArray, matte: Uint8ClampedArray, table: Uint8Array) {
  for (let i = 0; i < data.length; i += 4) data[i + 3] = Math.round(data[i + 3] * table[matte[i]] / 255);
}

/** Posição de cada JPEG num arquivo só de JPEGs em sequência (o que a análise grava). */
export function jpegOffsets(bytes: Uint8Array): [number, number][] {
  const list: [number, number][] = [];
  let start = -1;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 0xff) continue;
    if (bytes[i + 1] === 0xd8 && start < 0) { start = i; i++; }
    else if (bytes[i + 1] === 0xd9 && start >= 0) { list.push([start, i + 2]); start = -1; i++; }
  }
  return list;
}

export const DEFAULT_MATTE: ClipMatte = { edge: 0, fill: true };
export const cleanMatte = (matte: ClipMatte): ClipMatte => ({ edge: Math.round(Math.min(1, Math.max(-1, matte.edge)) * 100) / 100, fill: matte.fill });
export const validMatte = (value: any): ClipMatte | null =>
  value && typeof value === "object" && Number.isFinite(Number(value.edge ?? 0)) ? cleanMatte({ edge: Number(value.edge ?? 0), fill: value.fill !== false }) : null;
