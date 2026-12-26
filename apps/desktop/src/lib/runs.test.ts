import { describe, expect, it } from "vitest";
import type { MediaItem, TimelineClip } from "../types";
import { buildRenderPlan } from "./render";
import { joinRuns, runIds } from "./runs";

const clip = (id: string, start: number, duration: number, inPoint: number, extra: Partial<TimelineClip> = {}): TimelineClip => ({ id, mediaId: "m", trackId: "V1", start, duration, inPoint, ...extra });
const join = (clips: TimelineClip[]) => joinRuns(clips, clips, () => true).map((run) => [run.clip.id, run.clip.duration, run.pieces]);

describe("pedaços colados da mesma mídia", () => {
  it("prévia: a chave é a do primeiro pedaço, e muda na transição, no buraco e em outra mídia", () => {
    const ids = runIds([clip("a", 0, 1, 0), clip("b", 1, 1, 2), clip("c", 2, 1, 4, { transition: { type: "dissolve", duration: 0.5 } as never }), clip("d", 4, 1, 6), clip("e", 5, 1, 0, { mediaId: "x" })]);
    expect([...ids.values()]).toEqual(["a", "a", "c", "d", "e"]);
  });

  it("exportação: junta o que é igual, com a velocidade e o fade do fim", () => {
    expect(join([clip("a", 0, 1, 1, { speed: 2, fadeIn: 0.2 }), clip("b", 1, 1, 4, { speed: 2 }), clip("c", 2, 1, 6, { speed: 2, fadeOut: 0.2 })]))
      .toEqual([["a", 3, [{ from: 0, to: 2 }, { from: 3, to: 5 }, { from: 5, to: 7 }]]]);
  });

  it("não junta efeitos por clipe, voltas no arquivo, saltos grandes nem ajustes diferentes", () => {
    for (const other of [clip("b", 1, 1, 0), clip("b", 1, 1, 60), clip("b", 1, 1, 2, { volume: 0.5 }), clip("b", 1, 1, 2, { matte: {} as never }), clip("b", 1.1, 1, 2), clip("b", 1, 1, 2, { trackId: "V2" })]) {
      expect(join([clip("a", 0, 1, 0), other]).length).toBe(2);
    }
  });

  it("um arquivo aberto uma vez só, por mais pedaços que tenha", () => {
    const media = [{ id: "m", file: null, path: "C:/v.mp4", url: "", name: "v", kind: "video", size: 1 }] as MediaItem[];
    const clips = Array.from({ length: 50 }, (_, index) => clip(`c${index}`, index, 1, index * 1.5));
    const plan = buildRenderPlan({ tracks: [{ id: "V1", kind: "video" } as never], clips, captions: [] }, media, new Map(), { width: 100, height: 100, fps: 30, crf: 20, preset: "fast" } as never, 50);
    expect(plan.inputs.filter((arg) => arg === "-i").length).toBe(1);
    expect(plan.filter).toContain("concat=n=50:v=0:a=1");
  });
});
