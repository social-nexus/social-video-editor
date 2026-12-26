import { describe, expect, it } from "vitest";
import type { MediaItem, TimelineClip, TimelineState } from "../types";
import { blendCss, BLEND_MODES, validBlend } from "./blend";
import { buildRenderPlan } from "./render";

const media = [{ id: "m", path: "C:/v.png", name: "v.png", kind: "image", url: "", size: 1, file: null }] as MediaItem[];
const plan = (extra: Partial<TimelineClip>) => buildRenderPlan({
  tracks: ["v", "w"].map((id) => ({ id, name: id, kind: "video", muted: false, hidden: false, locked: false })),
  clips: [{ id: "a", mediaId: "m", trackId: "v", start: 0, duration: 3, inPoint: 0 }, { id: "b", mediaId: "m", trackId: "w", start: 1, duration: 1, inPoint: 0, ...extra }],
  captions: [],
} as unknown as TimelineState, media, new Map(), { width: 1080, height: 1920, fps: 30, crf: 20, preset: "veryfast" }, 3).filter;

describe("modos de mesclagem", () => {
  it("valida o que veio do projeto", () => {
    expect(validBlend("screen")).toBe("screen");
    for (const bad of ["normal", "toString", "", null, 3]) expect(validBlend(bad)).toBeNull();
    expect(blendCss("add")).toBe("plus-lighter");
    expect(blendCss(undefined)).toBeUndefined();
    expect(new Set(BLEND_MODES.map((mode) => mode.id)).size).toBe(BLEND_MODES.length);
  });
  it("mistura com as trilhas de baixo só no trecho do clipe", () => {
    const filter = plan({ blend: "multiply" });
    expect(filter).toContain("[o0]split[bu1][bx1]");
    expect(filter).toContain("[bx1]trim=start=1:end=2,format=gbrp[by1]");
    expect(filter).toContain("[bu1][bl1]overlay=");
    expect(plan({})).not.toContain("lut2");
  });
  it("clipe fora do centro: a camada ganha o tamanho do quadro antes de misturar", () => {
    const filter = plan({ blend: "screen", placement: { x: 0.2, y: 0, scale: 0.5, rotation: 0 } });
    expect(filter).toContain("[bk1][pl1]overlay=x=");
    expect(filter.indexOf("[bk1][pl1]")).toBeLessThan(filter.indexOf("lut2"));
  });
});
