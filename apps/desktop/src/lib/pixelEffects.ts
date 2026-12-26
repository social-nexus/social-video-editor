import type { ClipChroma } from "../types";
import { applyChroma } from "./chroma";
import { applyLut, type Lut } from "./lut";

/** Efeitos do preview feitos pixel a pixel (o CSS não dá conta): chroma key e depois o LUT, como na exportação. */
export type PixelEffects = { chroma?: ClipChroma; lut?: Lut; lutStrength?: number };

export function applyPixelEffects(data: Uint8ClampedArray, { chroma, lut, lutStrength }: PixelEffects) {
  if (chroma) applyChroma(data, chroma);
  if (lut) applyLut(data, lut, lutStrength);
}
