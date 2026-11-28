import type { ClipChroma } from "../types";

/**
 * Chroma key (fundo verde/azul): a mesma conta dos filtros `colorkey` e `despill` do ffmpeg,
 * feita no preview pixel a pixel e na exportação pelo próprio ffmpeg.
 * - similarity: quão longe da cor-chave ainda some (distância RGB normalizada, 0–1).
 * - blend: faixa de transição suave depois disso (0 = corte seco).
 * - spill: quanto do reflexo verde/azul é tirado das bordas e da pessoa (0 = nada).
 */
export const DEFAULT_CHROMA: ClipChroma = { color: "#00ff00", similarity: 0.3, blend: 0.1, spill: 0.6 };

export const CHROMA_SWATCHES = [
  { color: "#00ff00", label: "Verde puro" },
  { color: "#00b140", label: "Verde de estúdio" },
  { color: "#0047bb", label: "Azul de estúdio" },
  { color: "#0000ff", label: "Azul puro" },
];

const isColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round3 = (value: number) => Math.round(value * 1000) / 1000;

export const cleanChroma = (chroma: ClipChroma): ClipChroma => ({
  color: isColor(chroma.color) ? chroma.color.toLowerCase() : DEFAULT_CHROMA.color,
  similarity: round3(clamp(chroma.similarity, 0.01, 1)),
  blend: round3(clamp(chroma.blend, 0, 1)),
  spill: round3(clamp(chroma.spill, 0, 1)),
});

export function validChroma(value: any): ClipChroma | null {
  if (!value || typeof value !== "object") return null;
  const numbers = [value.similarity, value.blend, value.spill].map(Number);
  if (!numbers.every(Number.isFinite)) return null;
  return cleanChroma({ color: value.color, similarity: numbers[0], blend: numbers[1], spill: numbers[2] });
}

export const rgbOf = (hex: string): [number, number, number] => {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

/** Fundo azul (despill de azul) ou verde: a cor dominante da chave. */
export const isBlueKey = (hex: string) => { const [, g, b] = rgbOf(hex); return b > g; };

/** Transparência de um pixel (0–255), como o `colorkey` do ffmpeg. */
export function keyAlpha(r: number, g: number, b: number, key: [number, number, number], similarity: number, blend: number): number {
  const dr = r - key[0], dg = g - key[1], db = b - key[2];
  const diff = Math.sqrt((dr * dr + dg * dg + db * db) / (255 * 255 * 3));
  if (blend > 0.0001) return Math.trunc(clamp((diff - similarity) / blend, 0, 1) * 255);
  return diff > similarity ? 255 : 0;
}

/**
 * Tira o reflexo (como o `despill` do ffmpeg, mix 0,5): o canal da chave não passa da média dos outros dois.
 * `amount` = quanto disso aplicar (escala do canal no ffmpeg = −amount).
 */
export function despill(r: number, g: number, b: number, blue: boolean, amount: number): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255;
  if (blue) {
    const spill = Math.max(B - (R * 0.5 + G * 0.5), 0);
    return [r, g, Math.round(clamp(B - amount * spill, 0, 1) * 255)];
  }
  const spill = Math.max(G - (R * 0.5 + B * 0.5), 0);
  return [r, Math.round(clamp(G - amount * spill, 0, 1) * 255), b];
}

/** Aplica o chroma key nos pixels (RGBA, no lugar). */
export function applyChroma(data: Uint8ClampedArray, chroma: ClipChroma) {
  const key = rgbOf(chroma.color);
  const blue = isBlueKey(chroma.color);
  const { similarity, blend, spill } = chroma;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    // O colorkey troca a transparência (calculada nas cores originais); depois o despill mexe nas cores.
    const alpha = keyAlpha(r, g, b, key, similarity, blend);
    data[i + 3] = Math.min(data[i + 3], alpha);
    if (spill > 0) {
      const [nr, ng, nb] = despill(r, g, b, blue, spill);
      data[i] = nr; data[i + 1] = ng; data[i + 2] = nb;
    }
  }
}

const hex6 = (hex: string) => hex.slice(1).toUpperCase();
const n3 = (value: number) => String(round3(value));

/** Filtros do ffmpeg (no começo da cadeia do clipe, antes da correção de cor). */
export function chromaFilters(chroma: ClipChroma): string[] {
  const filters = ["format=rgba", `colorkey=color=0x${hex6(chroma.color)}:similarity=${n3(Math.max(0.00001, chroma.similarity))}:blend=${n3(chroma.blend)}`];
  // No despill, a escala do verde vale −1 por padrão (mesmo no fundo azul): sempre explícita.
  if (chroma.spill > 0) filters.push(isBlueKey(chroma.color)
    ? `despill=type=blue:mix=0.5:expand=0:green=0:blue=${n3(-chroma.spill)}`
    : `despill=type=green:mix=0.5:expand=0:green=${n3(-chroma.spill)}`);
  return filters;
}

/**
 * Cor do fundo achada sozinha: média dos pixels da borda da imagem em que verde ou azul dominam
 * (a pessoa costuma estar no meio). null = não parece um fundo verde/azul.
 */
export function detectKeyColor(data: Uint8ClampedArray, width: number, height: number): string | null {
  const sums = { green: [0, 0, 0, 0], blue: [0, 0, 0, 0] };
  const visit = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const target = g > r * 1.25 && g > b * 1.15 && g > 60 ? sums.green : b > r * 1.25 && b > g * 1.15 && b > 60 ? sums.blue : null;
    if (!target) return;
    target[0] += r; target[1] += g; target[2] += b; target[3]++;
  };
  const step = Math.max(1, Math.floor(Math.min(width, height) / 60));
  const band = Math.max(1, Math.floor(Math.min(width, height) * 0.08));
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    if (x < band || y < band || x >= width - band || y >= height - band) visit(x, y);
  }
  const best = sums.green[3] >= sums.blue[3] ? sums.green : sums.blue;
  const borderSamples = Math.ceil(width / step) * Math.ceil(height / step) - Math.ceil((width - 2 * band) / step) * Math.ceil((height - 2 * band) / step);
  if (!best[3] || best[3] < borderSamples * 0.25) return null;
  const to = (value: number) => Math.round(value / best[3]).toString(16).padStart(2, "0");
  return `#${to(best[0])}${to(best[1])}${to(best[2])}`;
}

