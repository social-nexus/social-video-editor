import { describe, expect, it } from "vitest";
import type { MediaItem, TimelineClip, TimelineState } from "../types";
import { backdropFilters, blurSigma, validAmount } from "./blur";
import { buildRenderPlan } from "./render";

const media = [{ id: "m", path: "C:/v.png", name: "v.png", kind: "image", url: "", size: 1, file: null }] as MediaItem[];
const plan = (extra: Partial<TimelineClip>) => buildRenderPlan({
  tracks: [{ id: "v", name: "V1", kind: "video", muted: false, hidden: false, locked: false }],
  clips: [{ id: "a", mediaId: "m", trackId: "v", start: 0, duration: 2, inPoint: 0, ...extra }], captions: [],
} as unknown as TimelineState, media, new Map(), { width: 1080, height: 1920, fps: 30, crf: 20, preset: "veryfast" }, 2).filter;

describe("desfoque", () => {
  it("a força acompanha o lado menor do quadro", () => {
    expect(blurSigma(1, 1080, 1920)).toBe(54);
    expect(blurSigma(1, 1920, 1080)).toBe(54);
    expect(blurSigma(0.5, 270, 480)).toBeCloseTo(6.75);
  });
  it("valida o valor do projeto", () => {
    expect(validAmount(0.4)).toBe(0.4);
    expect(validAmount(7)).toBe(1);
    for (const bad of [0, -1, "0.5", null, NaN, undefined]) expect(validAmount(bad)).toBeNull();
  });
  it("desfoca a mídia antes de completar as sobras (a borda da mídia continua firme)", () => {
    const filter = plan({ blur: 0.5 });
    expect(filter.indexOf("gblur=sigma=27")).toBeGreaterThan(filter.indexOf("force_original_aspect_ratio=decrease"));
    expect(filter.indexOf("gblur=sigma=27")).toBeLessThan(filter.indexOf("pad=1080:1920"));
    expect(plan({})).not.toContain("gblur");
  });
  it("fundo desfocado: cobre o quadro e a mídia entra por cima, na posição dela", () => {
    const filter = plan({ backdrop: 0.6 });
    expect(filter).toContain("split[ca0][cb0]");
    expect(filter).toContain("[bk0][pl0]overlay=");
    expect(backdropFilters(0.6, 1080, 1920)).toContain("crop=270:480");
    expect(backdropFilters(0.1, 1080, 1920)).toContain("crop=1080:1920");
  });
  it("mídia arrastada para fora do quadro: o fundo continua", () => {
    const placement = { x: 2, y: 2, scale: 0.1, rotation: 0 };
    expect(plan({ placement })).not.toContain("overlay=");
    expect(plan({ placement, backdrop: 0.6 })).toContain("gblur");
  });
});
