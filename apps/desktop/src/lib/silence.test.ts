import { describe, expect, it } from "vitest";
import type { TimelineClip, TimelineState } from "../types";
import { applyCuts, clipLevels, findSilences, linkedClips, suggestThreshold, timeAfterCuts, totalOf } from "./silence";

const clip = (id: string, trackId: string, start: number, duration: number, extra: Partial<TimelineClip> = {}): TimelineClip => ({ id, mediaId: "m", trackId, start, duration, inPoint: 0, ...extra });
/** [segundos, dB]… → medidas de 10 ms */
const sound = (...parts: [number, number][]) => Float32Array.from(parts.flatMap(([seconds, db]) => Array(Math.round(seconds * 100)).fill(db)));
const settings = { threshold: -40, minSilence: 0.5, padding: 0.1 };
const ids = () => { let n = 0; return () => `n${++n}`; };
const show = (clips: TimelineClip[]) => clips.map((c) => `${c.id} ${c.trackId} ${c.start}+${c.duration} in${c.inPoint}`);

describe("achar as pausas", () => {
  it("deixa o respiro dos dois lados, ignora pausas curtas e estalos", () => {
    const levels = sound([1, -20], [1, -60], [1, -20], [0.3, -60], [1, -20], [0.4, -60], [0.03, -15], [0.4, -60], [1, -20]);
    expect(findSilences(levels, 6.13, 1, settings)).toEqual([{ start: 1.1, end: 1.9 }, { start: 4.4, end: 5.03 }]);
  });

  it("no começo e no fim do clipe corta até a borda", () => {
    expect(findSilences(sound([1, -60], [2, -20], [1, -60]), 4.02, 1, settings)).toEqual([{ start: 0, end: 0.9 }, { start: 3.1, end: 4.02 }]);
  });

  it("a duração vale como se ouve: em 2x, 0,8 s de pausa viram 0,4 s e ficam", () => {
    const levels = sound([2, -20], [0.8, -60], [2, -20], [2, -60], [2, -20]);
    expect(findSilences(levels, 4.4, 2, settings)).toEqual([{ start: 2.5, end: 3.3 }]);
  });

  it("usa só o trecho do clipe, e sugere um limite entre o ruído e a voz", () => {
    const levels = sound([1, -20], [1, -60], [1, -20]);
    expect(clipLevels(levels, { inPoint: 1, duration: 0.5, speed: 2 }).length).toBe(100);
    for (const [voice, noise] of [[-20, -60], [-35, -50], [-15, -90]]) {
      const value = suggestThreshold(sound([3, voice], [1, noise]));
      expect(value).toBeGreaterThan(noise);
      expect(value).toBeLessThan(voice);
    }
  });
});

describe("tirar as pausas", () => {
  const hasSource = (c: TimelineClip) => c.mediaId !== "img";
  const cuts = [{ start: 2, end: 3 }, { start: 5, end: 7 }];
  const state = (clips: TimelineClip[]): TimelineState => ({ tracks: [], clips, captions: [] });

  it("divide o clipe, avança o ponto de entrada e puxa o que vem depois", () => {
    const next = applyCuts(state([clip("a", "V1", 0, 10, { inPoint: 1, speed: 2, fadeIn: 0.5, fadeOut: 0.5 }), clip("b", "V1", 10, 2), clip("m", "A2", 0, 12)]), cuts, new Set(["V1"]), { hasSource, follow: true, newId: ids() });
    expect(show(next.clips)).toEqual(["a V1 0+2 in1", "n1 V1 2+2 in7", "n2 V1 4+3 in15", "b V1 7+2 in0", "m A2 0+12 in0"]);
    expect(next.clips.map((c) => [c.fadeIn, c.fadeOut])).toEqual([[0.5, undefined], [undefined, undefined], [undefined, 0.5], [undefined, undefined], [undefined, undefined]]);
  });

  it("corte na borda não deixa pedaço vazio; imagem só encurta", () => {
    const next = applyCuts(state([clip("a", "V1", 2, 5), clip("i", "V2", 1, 5, { mediaId: "img" }), clip("j", "V2", 6, 0.5, { mediaId: "img" })]), cuts, new Set(["V1", "V2"]), { hasSource, follow: true, newId: ids() });
    expect(show(next.clips)).toEqual(["n1 V1 2+2 in1", "i V2 1+3 in0"]);
  });

  it("legendas e marcadores acompanham só se pedido", () => {
    const base: TimelineState = { tracks: [], clips: [clip("a", "V1", 0, 10)], captions: [{ id: "x", start: 1, end: 4, text: "x" }, { id: "y", start: 5.1, end: 6.9, text: "y" }], markers: [{ id: "k", time: 8, name: "k", color: "#ffffff" }] };
    const moved = applyCuts(base, cuts, new Set(["V1"]), { hasSource, follow: true });
    expect(moved.captions.map((c) => [c.id, c.start, c.end])).toEqual([["x", 1, 3]]);
    expect(moved.markers![0].time).toBe(5);
    expect(applyCuts(base, cuts, new Set(["V1"]), { hasSource, follow: false }).captions).toBe(base.captions);
  });

  it("vídeo e som separado (ou do mesmo grupo) são cortados juntos e cada trecho vira um grupo", () => {
    const video = clip("v", "V1", 1, 8, { inPoint: 2, volume: 0 });
    const clips = [video, clip("s", "A1", 1, 8, { inPoint: 2 }), clip("o", "A1", 12, 2, { inPoint: 2 }), clip("g", "V2", 0, 9, { mediaId: "x", group: "q" })];
    expect(linkedClips(video, clips).map((c) => c.id)).toEqual(["v", "s"]);
    const grouped = clips.map((c) => ({ ...c, group: "q" }));
    expect(linkedClips(grouped[0], grouped).length).toBe(4);
    const next = applyCuts(state([grouped[0], grouped[1]]), cuts, new Set(["V1", "A1"]), { hasSource, follow: true, newId: ids() });
    expect(next.clips.map((c) => c.start)).toEqual([1, 2, 4, 1, 2, 4]);
    expect(new Set(next.clips.map((c) => c.group)).size).toBe(3);
    expect(next.clips[0].group).toBe(next.clips[3].group);
  });

  it("conta o tempo tirado e onde um instante vai parar", () => {
    expect(totalOf(cuts)).toBe(3);
    expect([1, 2.5, 4, 6, 9].map((time) => timeAfterCuts(time, cuts))).toEqual([1, 2, 3, 4, 6]);
  });
});
