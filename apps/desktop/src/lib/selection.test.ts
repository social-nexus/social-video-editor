import { describe, expect, it } from "vitest";
import type { TimelineClip, Track } from "../types";
import { activeGroups, expandGroups, groupClips, regroupAfterSplit, renewGroups, toggleGroup, ungroupClips, groupTrackOffset, nudgeRoom, pasteCopies, placeClips, rangeSelection, removeClips, shiftGroup, toggleSelected } from "./selection";

const clip = (id: string, trackId: string, start: number, duration = 2): TimelineClip => ({ id, mediaId: "m", trackId, start, duration, inPoint: 0 });
const track = (id: string, kind: "video" | "audio", locked = false): Track => ({ id, kind, locked, hidden: false, muted: false });
const tracks = [track("V1", "video"), track("V2", "video"), track("V3", "video", true), track("A1", "audio")];
const at = (clips: TimelineClip[]) => Object.fromEntries(clips.map((c) => [c.id, `${c.trackId}@${c.start}`]));

describe("seleção de vários clipes", () => {
  it("Ctrl põe e tira; Shift pega o que está entre os dois, no tempo e nas trilhas", () => {
    expect(toggleSelected(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleSelected(["a", "b"], "a")).toEqual(["b"]);
    const clips = [clip("a", "V1", 0), clip("b", "V1", 2), clip("c", "V1", 4), clip("d", "V2", 3), clip("e", "A1", 2), clip("f", "V1", 6)];
    expect(rangeSelection(clips[0], clips[2], clips, ["V2", "V1", "A1"])).toEqual(["b", "c", "a"]);
    expect(rangeSelection(clips[2], clips[3], clips, ["V2", "V1", "A1"]).sort()).toEqual(["b", "c", "d"]);
  });

  it("move junto: mantém a distância, não passa do 0 e só muda de trilha se todos couberem", () => {
    const group = [clip("a", "V1", 1), clip("b", "V2", 4), clip("s", "A1", 1)];
    expect(at(shiftGroup(group, tracks, -3, "video", 0))).toEqual({ a: "V1@0", b: "V2@3", s: "A1@0" });
    expect(groupTrackOffset([group[0]], tracks, "video", 1)).toBe(1);
    expect(groupTrackOffset(group, tracks, "video", 1)).toBe(0); // V3 travada
    expect(groupTrackOffset([group[0]], tracks, "video", 2)).toBe(1);
    expect(at(shiftGroup([group[0], group[2]], tracks, 1, "video", 1))).toEqual({ a: "V2@2", s: "A1@2" });
  });

  it("solta por cima dos outros, mas o grupo não se corta sozinho", () => {
    const current = [clip("a", "V1", 0), clip("b", "V1", 2), clip("c", "V1", 4)];
    const { clips, touched } = placeClips(current, [{ ...current[0], start: 2 }, { ...current[1], start: 4 }], () => true);
    expect([at(clips), touched]).toEqual([{ a: "V1@2", b: "V1@4" }, 1]);
  });

  it("remove vários; em cascata fecha cada buraco só na trilha dele", () => {
    const clips = [clip("a", "V1", 0), clip("b", "V1", 2), clip("c", "V1", 4, 3), clip("d", "V1", 7), clip("s", "A1", 5)];
    expect(at(removeClips(clips, new Set(["a", "c"]), true))).toEqual({ b: "V1@0", d: "V1@2", s: "A1@5" });
    expect(at(removeClips(clips, new Set(["a", "c"]), false))).toEqual({ b: "V1@2", d: "V1@7", s: "A1@5" });
  });

  it("empurra até o primeiro vizinho de fora do grupo", () => {
    const clips = [clip("a", "V1", 1), clip("b", "V1", 3), clip("x", "V1", 5.3), clip("s", "A1", 0.4)];
    expect(nudgeRoom(clips, new Set(["a", "b"]), 1)).toBeCloseTo(0.3);
    expect(nudgeRoom(clips, new Set(["a", "s"]), -1)).toBeCloseTo(-0.4);
    expect(nudgeRoom(clips, new Set(["b"]), -1)).toBeCloseTo(0);
  });

  it("cola mantendo as distâncias; trilha travada ou que sumiu vai para outra, sem juntar duas numa só", () => {
    let n = 0;
    const id = () => `n${++n}`;
    const copied = [{ clip: clip("a", "V1", 3), kind: "video" as const }, { clip: clip("b", "V3", 4), kind: "video" as const }, { clip: clip("c", "sumiu", 3), kind: "video" as const }];
    const { tracks: next, clips } = pasteCopies(copied, tracks, 10, id);
    expect(next.length).toBe(5);
    expect(clips.map((c) => [c.trackId, c.start])).toEqual([["V1", 10], ["V2", 11], [next[4].id, 10]]);
    expect(new Set(clips.map((c) => c.id)).size).toBe(3);
  });
});

describe("grupos", () => {
  const g = (c: TimelineClip, group: string): TimelineClip => ({ ...c, group });
  const clips = [g(clip("a", "V1", 0), "x"), g(clip("b", "V1", 2), "x"), clip("c", "V1", 4), g(clip("d", "V1", 6), "y")];
  const names = (list: TimelineClip[]) => list.map((c) => c.group ?? "-");
  let n = 0;
  const id = () => `g${++n}`;

  it("clicar em um traz o grupo; Ctrl põe e tira o grupo inteiro; clipe que sobrou sozinho está solto", () => {
    expect(expandGroups(["b"], clips)).toEqual(["a", "b"]);
    expect(expandGroups(["c"], clips)).toEqual(["c"]);
    expect(toggleGroup(["c"], "a", clips)).toEqual(["c", "b", "a"]);
    expect(toggleGroup(["c", "b", "a"], "b", clips)).toEqual(["c"]);
    expect([...activeGroups(clips)]).toEqual(["x"]);
  });

  it("agrupar junta grupos num só; desagrupar solta todos os do grupo", () => {
    expect(names(groupClips(clips, new Set(["a", "b", "c"]), "z"))).toEqual(["z", "z", "z", "y"]);
    expect(names(ungroupClips(clips, new Set(["a"])))).toEqual(["-", "-", "-", "y"]);
  });

  it("cópias viram um grupo próprio; copiado sem o resto fica solto", () => {
    n = 0;
    expect(names(renewGroups(clips, id))).toEqual(["g1", "g1", "-", "-"]);
  });

  it("ao dividir, o que vem depois do corte vira outro grupo", () => {
    n = 0;
    const after = [g(clip("v", "V1", 0, 3), "x"), g(clip("v2", "V1", 3, 3), "x"), g(clip("s", "A1", 0, 3), "x"), g(clip("s2", "A1", 3, 3), "x"), g(clip("t", "V2", 5), "x"), g(clip("o", "V1", 8), "y")];
    expect(names(regroupAfterSplit(after, new Set(["v2", "s2"]), 3, id))).toEqual(["x", "g1", "x", "g1", "g1", "y"]);
  });
});
