import { describe, expect, it } from "vitest";
import { catchUpRate, shareMedia, transportNow } from "./previewSync";

describe("preview em janela separada", () => {
  it("o relógio anda sozinho enquanto toca e para no fim", () => {
    expect(transportNow({ playhead: 2, playing: false, at: 1000, end: 10 }, 5000)).toBe(2);
    expect(transportNow({ playhead: 2, playing: true, at: 1000, end: 10 }, 2500)).toBeCloseTo(3.5);
    expect(transportNow({ playhead: 9, playing: true, at: 0, end: 10 }, 5000)).toBe(10);
  });
  it("a mídia vai sem o arquivo do navegador", () => {
    const [item] = shareMedia([{ id: "m", file: new File([], "a.png"), path: "C:/a.png", url: "u", name: "a.png", kind: "image", size: 1 }]);
    expect("file" in item).toBe(false);
    expect(item.path).toBe("C:/a.png");
  });
});

describe("zoom do preview", () => {
  it("caber na área e crescer/diminuir em passos", async () => {
    const { nextZoom, previewSize } = await import("./guides");
    expect(previewSize({ width: 400, height: 600 }, 9 / 16, 1)).toEqual({ width: 338, height: 600 });
    expect(previewSize({ width: 400, height: 600 }, 16 / 9, 2)).toEqual({ width: 800, height: 450 });
    expect(nextZoom(1, 1)).toBe(1.25);
    expect(nextZoom(1, -1)).toBe(0.75);
    expect(nextZoom(4, 1)).toBe(4);
  });
});

describe("alcançar o playhead", () => {
  it("corrige aos poucos, para no ponto certo e mexe menos no som", () => {
    expect(catchUpRate(0.03, false, true)).toBe(1);
    expect(catchUpRate(0.03, true, true)).toBeCloseTo(1.06);
    expect(catchUpRate(-0.2, false, true)).toBe(0.75);
    expect(catchUpRate(0.2, false, false)).toBeCloseTo(1.06);
    expect(catchUpRate(0.01, true, false)).toBe(1);
  });
});
