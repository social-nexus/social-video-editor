import { expect, it } from "vitest";
import { clipFrameAt } from "./effects";
import { sliceAt } from "./frame";
import { placementAt } from "./keyframes";
import type { MediaItem, TimelineClip, TimelineState } from "../types";

const media: MediaItem[] = [{ id: "m", file: null, path: "D:\\a.mp4", url: "", name: "a.mp4", kind: "video", size: 1, duration: 600 }];
const clip = (id: string, extra: Partial<TimelineClip>): TimelineClip => ({ id, mediaId: "m", trackId: "v", start: 0, duration: 10, inPoint: 0, ...extra });
const state = (clips: TimelineClip[]): TimelineState => ({ tracks: [{ id: "v", kind: "video", hidden: false, muted: false, locked: false }], clips, captions: [{ id: "l", start: 298, end: 301, text: "oi" }, { id: "k", start: 0, end: 2, text: "antes" }] });

it("fica só o que aparece, perto do instante, na mesma parte da mídia e do movimento", () => {
  const long = clip("long", { start: 100, duration: 400, inPoint: 50, speed: 1, keys: { scale: [{ t: 0, v: [1], c: [0, 0, 1, 1] }, { t: 400, v: [3], c: [0, 0, 1, 1] }] } });
  const slice = sliceAt(state([clip("old", {}), long]), media, 300);
  expect(slice.state.clips.map((entry) => entry.id)).toEqual(["long"]);
  const [cut] = slice.state.clips, inside = slice.at - cut.start;
  expect(slice.at).toBeLessThanOrEqual(3);
  // O pedaço vai até o fim do clipe: o movimento não encolhe.
  expect(slice.duration).toBeCloseTo(cut.start + cut.duration, 3);
  expect(cut.inPoint + inside).toBeCloseTo(50 + 200, 3);
  expect(placementAt(cut, inside).scale).toBeCloseTo(placementAt(long, 200).scale, 3);
  expect(slice.state.captions).toMatchObject([{ id: "l", start: 0, end: 3 }]);
});

it("no meio de uma transição, leva também o clipe de antes", () => {
  const first = clip("a", { duration: 100, motion: { preset: "zoom-in", intensity: 0.2, smooth: false, from: { scale: 1, x: 0, y: 0 }, to: { scale: 1.2, x: 0, y: 0 } } as TimelineClip["motion"] });
  const second = clip("b", { start: 100, duration: 50, transition: { type: "dissolve", duration: 1 } });
  const slice = sliceAt(state([first, second]), media, 100.5);
  const a = slice.state.clips.find((entry) => entry.id === "a")!, b = slice.state.clips.find((entry) => entry.id === "b")!;
  expect(a.start + a.duration).toBeCloseTo(b.start, 6);
  expect(slice.at - b.start).toBeCloseTo(0.5, 6);
  expect(clipFrameAt(a, a.start + a.duration - 0.1).scale).toBeCloseTo(clipFrameAt(first, 99.9).scale, 3);
  // Depois da transição, não precisa mais dele.
  expect(sliceAt(state([first, second]), media, 102).state.clips).toHaveLength(1);
});
