import type { ClipCrop } from "../types";

/**
 * Corte (recorte) de um clipe: o pedaço da imagem/vídeo original que aparece, em frações da mídia
 * (x, y = canto de cima à esquerda; w, h = largura e altura). A mídia original nunca é alterada.
 */
export const FULL_CROP: ClipCrop = { x: 0, y: 0, w: 1, h: 1 };
export const MIN_CROP = 0.02;

const round = (value: number) => Math.round(value * 10000) / 10000;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function cleanCrop(crop: ClipCrop): ClipCrop {
  const w = clamp(crop.w, MIN_CROP, 1), h = clamp(crop.h, MIN_CROP, 1);
  return { x: round(clamp(crop.x, 0, 1 - w)), y: round(clamp(crop.y, 0, 1 - h)), w: round(w), h: round(h) };
}

export const isFullCrop = (crop: ClipCrop | undefined | null) =>
  !crop || (crop.x <= 0.0001 && crop.y <= 0.0001 && crop.w >= 0.9999 && crop.h >= 0.9999);

/** Corte salvo no projeto, validado (null = sem corte). */
export function validCrop(value: any): ClipCrop | null {
  if (!value || typeof value !== "object") return null;
  const numbers = [value.x, value.y, value.w, value.h].map(Number);
  if (!numbers.every(Number.isFinite)) return null;
  const crop = cleanCrop({ x: numbers[0], y: numbers[1], w: numbers[2], h: numbers[3] });
  return isFullCrop(crop) ? null : crop;
}

/** Proporção (largura/altura) do que sobra depois do corte. */
export const croppedAspect = (mediaAspect: number, crop: ClipCrop | undefined | null) =>
  isFullCrop(crop) ? mediaAspect : mediaAspect * crop!.w / crop!.h;

/** CSS do preview: mostra só o pedaço cortado (o encaixar/preencher vale para ele). */
export function cropViewBox(crop: ClipCrop | undefined | null): string | undefined {
  if (isFullCrop(crop)) return undefined;
  const p = (value: number) => `${round(value * 100)}%`;
  return `inset(${p(crop!.y)} ${p(1 - crop!.x - crop!.w)} ${p(1 - crop!.y - crop!.h)} ${p(crop!.x)})`;
}

/** Filtro do ffmpeg (no começo da cadeia do clipe, na mídia original). */
export function cropFilter(crop: ClipCrop): string {
  const v = (value: number) => String(round(value));
  return `crop=w='max(2,trunc(iw*${v(crop.w)}/2)*2)':h='max(2,trunc(ih*${v(crop.h)}/2)*2)':x='trunc(iw*${v(crop.x)})':y='trunc(ih*${v(crop.y)})'`;
}

/** Proporções prontas do editor de corte (largura/altura em pixels; null = livre). */
export const CROP_RATIOS: { id: string; label: string; ratio: number | null }[] = [
  { id: "free", label: "Livre", ratio: null },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "3:4", label: "3:4", ratio: 3 / 4 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
];

/** Maior corte centralizado com a proporção pedida (em pixels), dentro da mídia. */
export function centeredCrop(mediaAspect: number, ratio: number): ClipCrop {
  // Em frações da mídia: w/h = ratio / mediaAspect.
  const relative = ratio / mediaAspect;
  const w = relative >= 1 ? 1 : relative, h = relative >= 1 ? 1 / relative : 1;
  return cleanCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
}

export type CropHandle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * Arrasta uma alça do corte por (dx, dy) em frações da mídia. Com proporção fixa, a altura segue a largura
 * (ou o contrário, nas alças de cima/baixo). Nunca sai da mídia nem fica menor que o mínimo.
 */
export function dragCrop(start: ClipCrop, handle: CropHandle, dx: number, dy: number, mediaAspect: number, ratio: number | null): ClipCrop {
  if (handle === "move") return cleanCrop({ ...start, x: start.x + dx, y: start.y + dy });
  let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
  if (handle.includes("w")) left = clamp(left + dx, 0, right - MIN_CROP);
  if (handle.includes("e")) right = clamp(right + dx, left + MIN_CROP, 1);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - MIN_CROP);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + MIN_CROP, 1);
  if (ratio) {
    const relative = ratio / mediaAspect; // w/h em frações
    let w = right - left, h = bottom - top;
    const vertical = handle === "n" || handle === "s";
    if (vertical) w = h * relative; else h = w / relative;
    // Cabe na mídia a partir do lado fixo.
    const maxW = handle.includes("w") ? right : handle.includes("e") ? 1 - left : Math.min(1, 2 * Math.min(left + (right - left) / 2, 1 - (left + (right - left) / 2)));
    const maxH = handle.includes("n") ? bottom : handle.includes("s") ? 1 - top : Math.min(1, 2 * Math.min(top + (bottom - top) / 2, 1 - (top + (bottom - top) / 2)));
    const scale = Math.min(1, maxW / w, maxH / h);
    w *= scale; h *= scale;
    const cx = (left + right) / 2, cy = (top + bottom) / 2;
    if (handle.includes("w")) left = right - w; else if (handle.includes("e")) right = left + w; else { left = cx - w / 2; right = cx + w / 2; }
    if (handle.includes("n")) top = bottom - h; else if (handle.includes("s")) bottom = top + h; else { top = cy - h / 2; bottom = cy + h / 2; }
  }
  return cleanCrop({ x: left, y: top, w: right - left, h: bottom - top });
}
