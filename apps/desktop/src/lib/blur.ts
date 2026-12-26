/**
 * Desfoque de um clipe e "fundo desfocado" (a própria mídia, ampliada e desfocada, preenchendo as sobras do quadro).
 * A intensidade vai de 0 a 1 e vira uma fração do lado menor do quadro: o preview (pequeno) e a exportação ficam iguais.
 */
export const MAX_BLUR = 0.05;
export const DEFAULT_BACKDROP = 0.6;

/** Desvio do desfoque em px, para um quadro deste tamanho. */
export const blurSigma = (amount: number, width: number, height: number) => amount * MAX_BLUR * Math.min(width, height);

export const cleanAmount = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;

/** Valida o que veio do arquivo do projeto (null = desligado). */
export function validAmount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return cleanAmount(value) || null;
}

const n = (value: number) => String(Math.round(value * 1000) / 1000);

/** Desfoque no ffmpeg: com a cor multiplicada pela transparência, para as bordas de PNG/texto não escurecerem. */
export const blurFilters = (sigma: number) =>
  ["format=gbrap", "premultiply=inplace=1", `gblur=sigma=${n(sigma)}:steps=3`, "unpremultiply=inplace=1"];

/** Fundo desfocado: preenche o quadro. Desfoque grande é feito num quadro 4x menor (bem mais rápido, mesmo resultado). */
export function backdropFilters(amount: number, width: number, height: number): string[] {
  const sigma = blurSigma(amount, width, height);
  const k = sigma >= 12 ? 4 : 1;
  const w = Math.max(2, Math.round(width / k / 2) * 2), h = Math.max(2, Math.round(height / k / 2) * 2);
  return [
    `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=${k > 1 ? "area" : "bicubic"}`, `crop=${w}:${h}`,
    ...blurFilters(sigma / k), ...(k > 1 ? [`scale=${width}:${height}:flags=bicubic`] : []), "format=yuva420p",
  ];
}
