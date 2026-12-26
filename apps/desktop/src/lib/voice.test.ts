import { describe, expect, it } from "vitest";
import type { MediaItem, TimelineClip, Track } from "../types";
import { buildRenderPlan } from "./render";
import { validVoice, voiceKey, wantedVoices } from "./voice";

const media = [{ id: "m", file: null, path: "C:/v.mp4", url: "", name: "v", kind: "video", size: 1 }] as MediaItem[];
const track = (id: string, extra: Partial<Track> = {}): Track => ({ id, kind: "video", hidden: false, muted: false, locked: false, ...extra });
const clip = (id: string, start: number, inPoint: number, extra: Partial<TimelineClip> = {}): TimelineClip => ({ id, mediaId: "m", trackId: "V1", start, duration: 1, inPoint, voice: "medium", ...extra });
const settings = { width: 100, height: 100, fps: 30, crf: 20, preset: "fast" } as never;

describe("melhorar voz", () => {
  it("pede uma cópia por mídia e força, só do que se ouve", () => {
    const clips = [clip("a", 0, 0), clip("b", 1, 2), clip("c", 2, 0, { voice: "strong" }), clip("d", 3, 0, { voice: "light", volume: 0 }), clip("e", 0, 0, { voice: "light", trackId: "V2" })];
    expect(wantedVoices({ clips, tracks: [track("V1"), track("V2", { muted: true })] }, media)).toEqual([{ path: "C:/v.mp4", level: "medium" }, { path: "C:/v.mp4", level: "strong" }]);
    expect(validVoice("strong")).toBe("strong");
    expect(validVoice("x")).toBeNull();
  });

  it("exporta a imagem do original e o som da cópia, também com pedaços juntos", () => {
    const voices = new Map([[voiceKey("C:/v.mp4", "medium"), "D:/voz.flac"]]);
    const plan = (clips: TimelineClip[], tracks = [track("V1")]) => buildRenderPlan({ tracks, clips, captions: [] }, media, new Map(), settings, 3, null, new Map(), null, new Map(), new Map(), voices);
    const joined = plan([clip("a", 0, 1), clip("b", 1, 3)]);
    expect(joined.inputs).toEqual(["-ss", "1", "-t", "3.5", "-i", "C:/v.mp4", "-ss", "1", "-t", "3.5", "-i", "D:/voz.flac"]);
    expect(joined.filter).toContain("[0:v]");
    expect(joined.filter).toContain("[1:a]asplit=2");
    expect(joined.sources).toEqual(["D:/voz.flac", "C:/v.mp4"]);
    // Só som (trilha oculta): o vídeo nem é aberto. Sem a cópia: som original.
    expect(plan([clip("a", 0, 1)], [track("V1", { hidden: true })]).inputs).toEqual(["-ss", "1", "-t", "1.5", "-i", "D:/voz.flac"]);
    expect(plan([clip("a", 0, 1, { voice: "strong" })]).filter).toContain("[0:a]");
  });
});
