import { describe, expect, it } from "vitest";
import { chromaFilters, cleanChroma, DEFAULT_CHROMA, detectKeyColor, keyAlpha, validChroma } from "./chroma";
import { buildRenderPlan } from "./render";

describe("chroma key", () => {
  it("transparência como o colorkey: some perto da cor, borda suave depois", () => {
    expect(keyAlpha(0, 255, 0, [0, 255, 0], 0.3, 0.1)).toBe(0);
    expect(keyAlpha(255, 0, 0, [0, 255, 0], 0.3, 0.1)).toBe(255);
    const edge = keyAlpha(80, 200, 80, [0, 255, 0], 0.2, 0.2);
    expect(edge).toBeGreaterThan(0); expect(edge).toBeLessThan(255);
    expect(keyAlpha(80, 200, 80, [0, 255, 0], 0.2, 0)).toBe(255);
  });
  it("valida o que vem do arquivo", () => {
    expect(validChroma(null)).toBeNull();
    expect(validChroma({ color: "verde", similarity: 2, blend: -1, spill: 0.5 })).toEqual({ color: "#00ff00", similarity: 1, blend: 0, spill: 0.5 });
    expect(cleanChroma({ ...DEFAULT_CHROMA, color: "#00B140" }).color).toBe("#00b140");
  });
  it("filtros do ffmpeg: o despill azul não mexe no verde", () => {
    expect(chromaFilters(DEFAULT_CHROMA)).toEqual(["format=rgba", "colorkey=color=0x00FF00:similarity=0.3:blend=0.1", "despill=type=green:mix=0.5:expand=0:green=-0.6"]);
    expect(chromaFilters({ color: "#0047bb", similarity: 0.2, blend: 0, spill: 0.5 })[2]).toBe("despill=type=blue:mix=0.5:expand=0:green=0:blue=-0.5");
    expect(chromaFilters({ ...DEFAULT_CHROMA, spill: 0 })).toHaveLength(2);
  });
  it("acha o verde nas bordas (a pessoa fica no meio)", () => {
    const w = 40, h = 40, data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, middle = x > 12 && x < 28 && y > 8;
      data.set(middle ? [200, 150, 120, 255] : [20, 180, 60, 255], i);
    }
    expect(detectKeyColor(data, w, h)).toBe("#14b43c");
    expect(detectKeyColor(new Uint8ClampedArray(w * h * 4).fill(128), w, h)).toBeNull();
  });
  it("entra antes da cor na exportação", () => {
    const plan = buildRenderPlan({
      tracks: [{ id: "v", kind: "video", hidden: false, muted: false, locked: false }],
      clips: [{ id: "c", mediaId: "m", trackId: "v", start: 0, duration: 2, inPoint: 0, chroma: DEFAULT_CHROMA, color: { brightness: 0.1, contrast: 0, saturation: 0, temperature: 0, sepia: 0 } }],
      captions: [],
    }, [{ id: "m", file: null, path: "C:/a.png", url: "", name: "a.png", kind: "image", size: 1 }], new Map(), { width: 360, height: 640, fps: 30, crf: 20, preset: "veryfast" }, 2);
    expect(plan.filter.indexOf("colorkey")).toBeGreaterThan(0);
    expect(plan.filter.indexOf("colorkey")).toBeLessThan(plan.filter.indexOf("colorchannelmixer"));
  });
});
