import type { ClipLut } from "../types";

/**
 * LUT de cor (.cube): uma tabela que troca cada cor por outra.
 * O arquivo é lido e normalizado aqui (3D, entrada de 0 a 1), e a mesma tabela serve o preview e a exportação
 * (`lut3d` do ffmpeg, interpolação tetraédrica).
 */
export type Lut = {
  /** Pontos por lado do cubo. */
  size: number;
  /** size³ × RGB, com o vermelho variando mais rápido (ordem do .cube). */
  table: Float32Array;
};

/** Lado do cubo usado quando o arquivo precisa ser convertido (LUT 1D ou com outra faixa de entrada). */
const RESAMPLED_SIZE = 65;
const MAX_SIZE_3D = 129;
const MAX_SIZE_1D = 65536;

type Range = { min: number[]; max: number[] };
const unitRange = (): Range => ({ min: [0, 0, 0], max: [1, 1, 1] });
const isUnit = (range: Range) => range.min.every((v) => v === 0) && range.max.every((v) => v === 1);

/** Lê um .cube (3D, 1D ou os dois juntos). Lança um erro com a explicação se o arquivo não servir. */
export function parseCube(text: string): Lut {
  let size1 = 0, size3 = 0;
  const range1 = unitRange(), range3 = unitRange();
  const values: number[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (/^[-+.\d]/.test(line)) {
      const rgb = parts.slice(0, 3).map(Number);
      if (rgb.length !== 3 || !rgb.every(Number.isFinite)) throw new Error("O arquivo .cube tem uma linha de cor inválida.");
      values.push(rgb[0], rgb[1], rgb[2]);
      continue;
    }
    const numbers = parts.slice(1).map(Number);
    const all = (v: number) => [v, v, v];
    const ok = (count: number) => numbers.length >= count && numbers.slice(0, count).every(Number.isFinite);
    switch (parts[0].toUpperCase()) {
      case "LUT_3D_SIZE": size3 = numbers[0]; break;
      case "LUT_1D_SIZE": size1 = numbers[0]; break;
      case "DOMAIN_MIN": if (ok(3)) { range1.min = numbers.slice(0, 3); range3.min = numbers.slice(0, 3); } break;
      case "DOMAIN_MAX": if (ok(3)) { range1.max = numbers.slice(0, 3); range3.max = numbers.slice(0, 3); } break;
      case "LUT_1D_INPUT_RANGE": if (ok(2)) { range1.min = all(numbers[0]); range1.max = all(numbers[1]); } break;
      case "LUT_3D_INPUT_RANGE": if (ok(2)) { range3.min = all(numbers[0]); range3.max = all(numbers[1]); } break;
      default: break; // TITLE e outros cabeçalhos
    }
  }
  if (!size1 && !size3) throw new Error("O arquivo não parece ser um LUT .cube.");
  if (size3 && !(Number.isInteger(size3) && size3 >= 2 && size3 <= MAX_SIZE_3D)) throw new Error("Tamanho de LUT 3D não suportado.");
  if (size1 && !(Number.isInteger(size1) && size1 >= 2 && size1 <= MAX_SIZE_1D)) throw new Error("Tamanho de LUT 1D não suportado.");
  for (const range of [range1, range3]) if (range.max.some((v, i) => !(v > range.min[i]))) throw new Error("Faixa de entrada do LUT inválida.");
  if (values.length !== (size1 + size3 ** 3) * 3) throw new Error("O arquivo .cube está incompleto ou tem linhas a mais.");

  const table1 = size1 ? Float32Array.from(values.slice(0, size1 * 3)) : null;
  const cube = size3 ? { size: size3, table: Float32Array.from(values.slice(size1 * 3)) } : null;
  if (cube && !table1 && isUnit(range3)) return cube;

  // 1D, faixa diferente ou 1D + 3D: vira um cubo comum, de entrada 0 a 1.
  const size = RESAMPLED_SIZE;
  const table = new Float32Array(size ** 3 * 3);
  const out: [number, number, number] = [0, 0, 0];
  const normal = (v: number, range: Range, c: number) => Math.min(1, Math.max(0, (v - range.min[c]) / (range.max[c] - range.min[c])));
  const curve = (v: number, c: number) => {
    const x = normal(v, range1, c) * (size1 - 1);
    const low = Math.min(size1 - 1, Math.floor(x)), high = Math.min(size1 - 1, low + 1);
    return table1![low * 3 + c] + (table1![high * 3 + c] - table1![low * 3 + c]) * (x - low);
  };
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let rgb = [r / (size - 1), g / (size - 1), b / (size - 1)];
    if (table1) rgb = rgb.map(curve);
    if (cube) {
      sampleLut(cube, normal(rgb[0], range3, 0), normal(rgb[1], range3, 1), normal(rgb[2], range3, 2), out);
      rgb = out;
    }
    table[i++] = rgb[0]; table[i++] = rgb[1]; table[i++] = rgb[2];
  }
  return { size, table };
}

/** Cor na tabela para uma entrada de 0 a 1 (interpolação tetraédrica, como o padrão do `lut3d`). */
export function sampleLut(lut: Lut, r: number, g: number, b: number, out: [number, number, number]) {
  const { size, table } = lut;
  const last = size - 1;
  const x = r * last, y = g * last, z = b * last;
  const x0 = x | 0, y0 = y | 0, z0 = z | 0;
  const dx = x - x0, dy = y - y0, dz = z - z0;
  // Distância na tabela até o próximo ponto de cada canal (0 na borda).
  const sx = x0 < last ? 3 : 0, sy = y0 < last ? size * 3 : 0, sz = z0 < last ? size * size * 3 : 0;
  const p000 = (z0 * size * size + y0 * size + x0) * 3;
  const p111 = p000 + sx + sy + sz;
  // Caminho do canto 000 ao 111 passando primeiro pelo canal com a maior fração.
  let p1: number, p2: number, d1: number, d2: number, d3: number;
  if (dx > dy) {
    if (dy > dz) { p1 = p000 + sx; p2 = p1 + sy; d1 = dx; d2 = dy; d3 = dz; }
    else if (dx > dz) { p1 = p000 + sx; p2 = p1 + sz; d1 = dx; d2 = dz; d3 = dy; }
    else { p1 = p000 + sz; p2 = p1 + sx; d1 = dz; d2 = dx; d3 = dy; }
  } else if (dz > dy) { p1 = p000 + sz; p2 = p1 + sy; d1 = dz; d2 = dy; d3 = dx; }
  else if (dz > dx) { p1 = p000 + sy; p2 = p1 + sz; d1 = dy; d2 = dz; d3 = dx; }
  else { p1 = p000 + sy; p2 = p1 + sx; d1 = dy; d2 = dx; d3 = dz; }
  const w0 = 1 - d1, w1 = d1 - d2, w2 = d2 - d3;
  for (let c = 0; c < 3; c++) out[c] = w0 * table[p000 + c] + w1 * table[p1 + c] + w2 * table[p2 + c] + d3 * table[p111 + c];
}

/** Aplica o LUT nos pixels (RGBA, no lugar; a transparência não muda). `strength`: 0 = original, 1 = LUT inteiro. */
export function applyLut(data: Uint8ClampedArray, lut: Lut, strength = 1) {
  const out: [number, number, number] = [0, 0, 0];
  let lastKey = -1, lr = 0, lg = 0, lb = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = r << 16 | g << 8 | b;
    if (key !== lastKey) {
      lastKey = key;
      sampleLut(lut, r / 255, g / 255, b / 255, out);
      // O ffmpeg corta a fração (não arredonda) ao voltar para 8 bits.
      lr = toByte(r + (out[0] * 255 - r) * strength);
      lg = toByte(g + (out[1] * 255 - g) * strength);
      lb = toByte(b + (out[2] * 255 - b) * strength);
    }
    data[i] = lr; data[i + 1] = lg; data[i + 2] = lb;
  }
}
/** A folga evita perder 1 quando a conta dá, por exemplo, 127,99999. */
const toByte = (value: number) => value <= 0 ? 0 : value >= 255 ? 255 : Math.floor(value + 1e-3);

/** O LUT, já com a intensidade misturada, como texto .cube para o ffmpeg. */
export function toCube(lut: Lut, strength = 1): string {
  const { size, table } = lut;
  const lines = [`LUT_3D_SIZE ${size}`];
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const own = [r / (size - 1), g / (size - 1), b / (size - 1)];
    lines.push(own.map((v, c) => (v + (table[i + c] - v) * strength).toFixed(6)).join(" "));
    i += 3;
  }
  return `${lines.join("\n")}\n`;
}

export const lutName = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.cube$/i, "") || "LUT";

export const cleanStrength = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;

/** Valida o que veio do arquivo do projeto. */
export function validLut(value: any): ClipLut | null {
  if (!value || typeof value !== "object" || typeof value.path !== "string" || !/\.cube$/i.test(value.path)) return null;
  const strength = Number(value.strength ?? 1);
  return { path: value.path, name: typeof value.name === "string" && value.name ? value.name : lutName(value.path),
    strength: Number.isFinite(strength) ? cleanStrength(strength) : 1 };
}

/** Caminho dentro de um filtro do ffmpeg, entre aspas simples (mesma regra do Rust). O apóstrofo passa por duas leituras: a do grafo e a da opção. */
const filterPath = (path: string) => path.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "'\\\\\\''");

/** Filtros do ffmpeg (depois do chroma key e antes da correção de cor). */
export const lutFilters = (file: string) => ["format=rgba", `lut3d=file='${filterPath(file)}':interp=tetrahedral`];
