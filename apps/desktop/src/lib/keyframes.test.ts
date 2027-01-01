import { describe, expect, it } from "vitest";
import { channelAt, channelExpr, clearKeys, curveAt, CURVES, keyTimes, largestScale, linearTimes, moveKeys, opacityAt, placeClipAt, placementAt, setChannel, setCurve, toggleKey, validKeys, volumeKeysAt } from "./keyframes";
import { changeClipSpeed, splitClip } from "./timeline";
import { overwriteRange } from "./tracks";
import { clipGainAt } from "./audio";
import { buildRenderPlan } from "./render";
import { joinRuns } from "./runs";
import type { KeyChannel, KeyCurve, MediaItem, TimelineClip, TimelineState } from "../types";

const LINEAR: KeyCurve = [0, 0, 1, 1];
const clip = (extra: Partial<TimelineClip> = {}): TimelineClip => ({ id: "c", mediaId: "m", trackId: "v", start: 10, duration: 4, inPoint: 2, ...extra });
/** Calcula a expressão do ffmpeg em JavaScript. */
const evaluate = (expr: string, t: number) => new Function("t", "T", "lt", "IF", `return ${expr.replace(/\bif\(/g, "IF(")}`)(t, t, (a: number, b: number) => a < b ? 1 : 0, (c: number, a: number, b: number) => c ? a : b) as number;

describe("curvas", () => {
  it("começam no 0 e terminam no 1", () => {
    for (const { curve } of CURVES) { expect(curveAt(curve, 0)).toBe(0); expect(curveAt(curve, 1)).toBe(1); }
  });
  it("valores no meio", () => {
    expect(curveAt(LINEAR, 0.3)).toBe(0.3);
    expect(curveAt([0.42, 0, 0.58, 1], 0.5)).toBeCloseTo(0.5, 5);
    expect(curveAt([0.42, 0, 0.58, 1], 0.25)).toBeCloseTo(0.1292, 3);
    expect(Math.max(...Array.from({ length: 50 }, (_, i) => curveAt([0.34, 1.56, 0.64, 1], i / 50)))).toBeGreaterThan(1.05);
    expect(curveAt("hold", 0.99)).toBe(0);
  });
});

describe("edição", () => {
  it("o primeiro keyframe guarda o valor atual; mudar o valor cria outro no instante", () => {
    let c = toggleKey(clip({ placement: { x: 0.1, y: 0, scale: 2, rotation: 0 } }), "scale", 1);
    expect(c.keys!.scale).toMatchObject([{ t: 1, v: [2] }]);
    c = setChannel(c, "scale", 3, [3]);
    expect(c.keys!.scale!.map((key) => key.t)).toEqual([1, 3]);
    expect(channelAt(c, "scale", 0)).toEqual([2]);
    expect(channelAt(c, "scale", 2)[0]).toBeCloseTo(2.5, 3);
    expect(channelAt(c, "scale", 9)).toEqual([3]);
    c = setChannel(c, "scale", 3.005, [4]);
    expect(c.keys!.scale).toHaveLength(2);
  });
  it("sem keyframes, muda o valor fixo", () => {
    expect(setChannel(clip(), "opacity", 1, [0.5])).toMatchObject({ opacity: 0.5 });
    expect(setChannel(clip({ opacity: 0.5 }), "opacity", 1, [1]).opacity).toBeUndefined();
    expect(setChannel(clip(), "position", 1, [0.2, 0.1]).placement).toEqual({ x: 0.2, y: 0.1, scale: 1, rotation: 0 });
  });
  it("tirar o último volta ao valor fixo", () => {
    const c = toggleKey(toggleKey(clip({ opacity: 0.4 }), "opacity", 1), "opacity", 1);
    expect(c.keys).toBeUndefined();
    expect(c.opacity).toBe(0.4);
    const two = setChannel(toggleKey(clip(), "position", 0), "position", 2, [1, 0]);
    expect(clearKeys(two, ["position"], 2).placement!.x).toBe(1);
  });
  it("arrastar na prévia cria keyframe só do que mudou", () => {
    const c = setChannel(toggleKey(toggleKey(clip(), "position", 0), "scale", 0), "position", 2, [0.5, 0]);
    const moved = placeClipAt(c, { ...placementAt(c, 1), x: 0.4 }, 1);
    expect(moved.keys!.position).toHaveLength(3);
    expect(moved.keys!.scale).toHaveLength(1);
  });
  it("girar na prévia segue pelo lado mais perto", () => {
    const c = setChannel(toggleKey(clip(), "rotation", 0), "rotation", 1, [170]);
    expect(channelAt(placeClipAt(c, { x: 0, y: 0, scale: 1, rotation: -170 }, 1), "rotation", 1)).toEqual([190]);
  });
  it("mover no tempo troca o que houver no destino", () => {
    const c = setChannel(setChannel(toggleKey(clip(), "scale", 0), "scale", 2, [2]), "scale", 3, [3]);
    const moved = moveKeys(c, 2, 3);
    expect(moved.keys!.scale!.map((key) => [key.t, key.v[0]])).toEqual([[0, 1], [3, 2]]);
    expect(keyTimes(c)).toEqual([0, 2, 3]);
  });
  it("volume: o do clipe passa para o keyframe, e o mudo continua valendo", () => {
    const c = setChannel(toggleKey(clip({ volume: 0.5 }), "volume", 0), "volume", 2, [1]);
    expect(c.volume).toBeUndefined();
    expect(volumeKeysAt(c, 0)).toBe(0.5);
    expect(clipGainAt(setCurve(c, "volume", null, LINEAR), 11)).toBeCloseTo(0.75, 5);
    expect(clipGainAt({ ...c, volume: 0 }, 11)).toBe(0);
  });
});

describe("cortes e velocidade", () => {
  const moving = setChannel(toggleKey(clip(), "position", 0.5), "position", 3.5, [1, 0]);
  const xAt = (c: TimelineClip, time: number) => placementAt(c, time - c.start).x;
  it("dividir não muda o movimento", () => {
    const [a, b] = splitClip(moving, 11.7, "d", true)!;
    for (const time of [10.2, 11, 11.69]) expect(xAt(a, time)).toBeCloseTo(xAt(moving, time), 4);
    for (const time of [11.7, 12.5, 13.9]) expect(xAt(b, time)).toBeCloseTo(xAt(moving, time), 4);
    expect(keyTimes(a)).toEqual([0.5]);
    expect(keyTimes(b)).toEqual([1.8]);
  });
  it("sobrescrever o meio não muda o resto", () => {
    const right = overwriteRange([moving], "v", 11, 12, () => true, () => "n").find((entry) => entry.start === 12)!;
    expect(xAt(right, 12.8)).toBeCloseTo(xAt(moving, 12.8), 4);
  });
  it("velocidade dobrada: metade do tempo", () => {
    const fast = changeClipSpeed("c", [moving], 2, null, false).clips[0];
    expect(fast.keys!.position!.map((key) => key.t)).toEqual([0.25, 1.75]);
  });
  it("pedaços com keyframes não são juntados na exportação", () => {
    const [a, b] = splitClip(moving, 12, "d", true)!;
    expect(joinRuns([a, b], [a, b], () => true)).toHaveLength(2);
  });
});

describe("projeto", () => {
  it("valida o que veio do arquivo", () => {
    expect(validKeys({ scale: [{ t: 2, v: [9] }, { t: 0, v: [1], c: "hold" }, { t: "x", v: [1] }, { t: 1, v: [1, 2] }], nada: [] }))
      .toEqual({ scale: [{ t: 0, v: [1], c: "hold" }, { t: 2, v: [5], c: [0.42, 0, 0.58, 1] }] });
    expect(validKeys({ scale: [] })).toBeNull();
    expect(validKeys("x")).toBeNull();
    const c = setChannel(toggleKey(clip(), "position", 0), "position", 2, [0.5, -0.5]);
    expect(validKeys(JSON.parse(JSON.stringify(c.keys)))).toEqual(c.keys);
  });
});

describe("exportação", () => {
  it("a expressão dá o mesmo valor da prévia", () => {
    const limits: [KeyChannel, number][] = [["position", 0.0006], ["scale", 0.0008], ["rotation", 0.06], ["opacity", 0.006], ["volume", 0.006]];
    for (const [channel, limit] of limits) for (const { curve } of [...CURVES, { curve: [0.9, -1, 0.1, 2] as KeyCurve }]) {
      const to = channel === "position" ? [1, -0.5] : channel === "rotation" ? [360] : channel === "scale" ? [3] : [0];
      let c = setChannel(toggleKey(clip(), channel, 0.5), channel, 2, to);
      c = setChannel(c, channel, 3.2, channel === "position" ? [0.2, 0.3] : [0.7]);
      c = setCurve(c, channel, null, curve);
      to.forEach((_, index) => {
        const expr = channelExpr(c, channel, index);
        for (let t = 0; t <= 4; t += 0.0137) expect(Math.abs(evaluate(expr, t) - channelAt(c, channel, t)[index])).toBeLessThan(limit);
      });
    }
  });
  it("sem mudança vira um número", () => {
    expect(channelExpr(clip({ opacity: 0.5 }), "opacity")).toBe("0.5");
    expect(channelExpr(toggleKey(clip(), "scale", 1), "scale")).toBe("1");
  });
  it("maior tamanho conta o que passa do ponto", () => {
    const c = setCurve(setChannel(toggleKey(clip(), "scale", 0), "scale", 1, [2]), "scale", null, [0.34, 1.56, 0.64, 1]);
    expect(largestScale(c)).toBeGreaterThan(2.05);
  });
  it("salto vira dois instantes colados", () => {
    const c = setCurve(setChannel(toggleKey(clip(), "opacity", 0), "opacity", 2, [0]), "opacity", null, "hold");
    expect(linearTimes(c, ["opacity"], 0.04)).toEqual([0, 1.96, 2, 4]);
    expect(opacityAt(c, 1.99)).toBe(1);
  });
  it("plano: posição, opacidade e volume entram no filtro; sem keyframes nada muda", () => {
    const media: MediaItem[] = [{ id: "m", file: null, path: "D:/v.mp4", url: "", name: "v", kind: "video", size: 1 }];
    const plan = (c: TimelineClip) => {
      const state: TimelineState = { tracks: [{ id: "v", kind: "video", hidden: false, muted: false, locked: false }], clips: [c], captions: [] };
      return buildRenderPlan(state, media, new Map(), { width: 1920, height: 1080, fps: 30, crf: 21, preset: "medium" }, 14).filter;
    };
    const plain = plan(clip());
    expect(plain).not.toMatch(/alphamerge|lutyuv|rotate|eval=frame/);
    let c = setChannel(toggleKey(clip(), "position", 0), "position", 2, [0.5, 0]);
    c = setChannel(toggleKey(c, "rotation", 0), "rotation", 2, [90]);
    c = setChannel(toggleKey(c, "opacity", 0), "opacity", 2, [0]);
    c = setChannel(toggleKey(c, "volume", 0), "volume", 2, [0]);
    const filter = plan(c);
    expect(filter).toContain("rotate=a=");
    expect(filter).toContain("alphamerge");
    expect(filter).toContain("volume=eval=frame");
    expect(plan(clip({ opacity: 0.5 }))).toContain("lutyuv=a='val*0.5'");
  });
});
