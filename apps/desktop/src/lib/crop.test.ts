import { describe, expect, it } from "vitest";
import { centeredCrop, cropFilter, croppedAspect, cropViewBox, dragCrop, FULL_CROP, isFullCrop, validCrop } from "./crop";

describe("corte", () => {
  it("valida e reconhece a mídia inteira", () => {
    expect(validCrop({ x: 0, y: 0, w: 1, h: 1 })).toBeNull();
    expect(validCrop({ x: 0.9, y: 0, w: 0.5, h: 1 })).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 });
    expect(validCrop("x")).toBeNull();
    expect(isFullCrop(undefined)).toBe(true);
  });
  it("preview (CSS) e exportação (ffmpeg) recortam o mesmo pedaço", () => {
    const crop = { x: 0.1, y: 0.2, w: 0.5, h: 0.25 };
    expect(cropViewBox(crop)).toBe("inset(20% 40% 55% 10%)");
    expect(cropViewBox(FULL_CROP)).toBeUndefined();
    expect(cropFilter(crop)).toBe("crop=w='max(2,trunc(iw*0.5/2)*2)':h='max(2,trunc(ih*0.25/2)*2)':x='trunc(iw*0.1)':y='trunc(ih*0.2)'");
    expect(croppedAspect(16 / 9, crop)).toBeCloseTo(16 / 9 * 2);
  });
  it("corte centralizado na proporção pedida", () => {
    const crop = centeredCrop(16 / 9, 9 / 16); // vertical num vídeo deitado
    expect(crop.h).toBe(1);
    expect(croppedAspect(16 / 9, crop)).toBeCloseTo(9 / 16, 3);
    expect(crop.x).toBeCloseTo((1 - crop.w) / 2, 4);
  });
  it("alças: livre, proporção fixa e sem sair da mídia", () => {
    const start = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
    expect(dragCrop(start, "se", 0.1, 0.05, 1, null)).toEqual({ x: 0.2, y: 0.2, w: 0.5, h: 0.45 });
    const locked = dragCrop(start, "e", 0.2, 0, 1, 1);
    expect(locked.w).toBeCloseTo(locked.h, 4);
    expect(dragCrop(start, "move", 5, 5, 1, null)).toEqual({ x: 0.6, y: 0.6, w: 0.4, h: 0.4 });
    const big = dragCrop(start, "se", 5, 5, 16 / 9, 16 / 9);
    expect(big.x + big.w).toBeLessThanOrEqual(1);
    expect(big.y + big.h).toBeLessThanOrEqual(1);
  });
});
