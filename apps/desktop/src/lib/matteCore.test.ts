import { describe, expect, it } from "vitest";
import type { MediaItem, TimelineState } from "../types";
import { applyMatte, coveringMatte, edgeFilter, edgeTable, fillHoles, jpegOffsets, matteFps, matteIndex, matteRange, sameFrame, steady, toMatte, validMatte, type MatteInfo } from "./matteCore";
import { buildRenderPlan } from "./render";

const info: MatteInfo = { id: "1", path: "D:\\v.mp4", start: 2, fps: 24, frames: 48, still: false, width: 480, height: 864, file: "C:\\m\\1.mjpeg", filled: "C:\\m\\1-filled.mjpeg" };

describe("remoção de fundo com IA", () => {
  it("quadros por segundo e trecho com folga, dentro da mídia", () => {
    expect([matteFps(24), matteFps(30000 / 1001), matteFps(60), matteFps(null)]).toEqual([24, 30000 / 1001, 30, 30]);
    expect(matteRange(0.5, 2, 24, 10)).toEqual({ first: 0, frames: 72 });
    expect(matteRange(5, 9.9, 24, 10)).toEqual({ first: 96, frames: 144 });
  });

  it("acha o recorte que cobre o trecho e o quadro de cada instante", () => {
    expect(coveringMatte([info], "D:\\v.mp4", 2, 4)).toBe(info);
    expect(coveringMatte([info], "D:\\v.mp4", 1, 3)).toBeUndefined();
    expect(coveringMatte([info], "D:\\outro.mp4", 2, 3)).toBeUndefined();
    expect([matteIndex(info, 2), matteIndex(info, 2 + 5 / 24), matteIndex(info, 0), matteIndex(info, 99)]).toEqual([0, 5, 0, 47]);
  });

  it("preenche o olho, mas não o fundo, nem o contorno, nem um vão grande", () => {
    const w = 60, h = 60, m = new Uint8Array(w * h);
    const rect = (x0: number, y0: number, x1: number, y1: number, v: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = v; };
    rect(9, 9, 51, 60, 160); // meio-tom do contorno
    rect(10, 10, 50, 60, 255); // personagem, encostado embaixo
    rect(14, 14, 20, 20, 140); rect(15, 15, 19, 19, 5); // olho com borda suave
    rect(22, 30, 40, 50, 0); // vão grande
    const f = fillHoles(m, w, h);
    const at = (x: number, y: number) => f[y * w + x];
    expect([at(16, 16), at(14, 14), at(9, 30), at(30, 40), at(2, 2)]).toEqual([255, 255, 160, 0, 0]);
  });

  it("tira a piscada de um quadro só e respeita movimento", () => {
    expect([...steady(Uint8Array.of(250, 0, 250), Uint8Array.of(0, 120, 250), Uint8Array.of(250, 250, 250))]).toEqual([250, 120, 250]);
  });

  it("repete o recorte só em desenho parado", () => {
    const a = new Uint8Array(100_000).fill(100), b = new Uint8Array(a).fill(104), c = new Uint8Array(a).fill(200, 0, 500);
    expect([sameFrame(a, b), sameFrame(a, c)]).toEqual([true, false]);
  });

  it("borda: tabela do preview e filtro da exportação", () => {
    expect([...edgeTable(0)].every((v, i) => v === i)).toBe(true);
    expect(edgeTable(0.5)[102]).toBe(0);
    expect(edgeTable(-0.5)[153]).toBe(255);
    expect(edgeFilter(0)).toBe("");
    expect(edgeFilter(0.5)).toContain("val/255-0.4000)/0.6000");
    const pixel = Uint8ClampedArray.of(1, 2, 3, 128);
    applyMatte(pixel, Uint8ClampedArray.of(128, 0, 0, 255), edgeTable(0));
    expect(pixel[3]).toBe(64);
  });

  it("separa os JPEGs e lê os ajustes salvos", () => {
    expect(jpegOffsets(Uint8Array.of(0xff, 0xd8, 7, 0xff, 0, 0xff, 0xd9, 0xff, 0xd8, 0xff, 0xd9))).toEqual([[0, 7], [7, 11]]);
    expect([...toMatte(Float32Array.of(-20, 0, 20))]).toEqual([0, 128, 255]);
    expect(validMatte({ edge: 9 })).toEqual({ edge: 1, fill: true });
    expect(validMatte(null)).toBeNull();
  });

  it("exportação: recorte no quadro certo, com o mesmo corte e velocidade; sem recorte, nada muda", () => {
    const media = [{ id: "v", path: info.path, name: "v.mp4", kind: "video" }] as unknown as MediaItem[];
    const state = { captions: [], tracks: [{ id: "V1", kind: "video", hidden: false, muted: true, locked: false }],
      clips: [{ id: "c", mediaId: "v", trackId: "V1", start: 1, duration: 0.5, inPoint: 2.5, speed: 2, matte: { edge: 0, fill: true }, crop: { x: 0, y: 0, w: 0.5, h: 1 } }] } as unknown as TimelineState;
    const settings = { width: 1080, height: 1920, fps: 30, crf: 20, preset: "medium" };
    const plan = buildRenderPlan(state, media, new Map(), settings, 2, null, new Map(), null, new Map(), new Map([["c", info]]));
    expect(plan.inputs.join(" ")).toContain("-f mjpeg -framerate 24.000000 -i C:\\m\\1-filled.mjpeg");
    expect(plan.filter).toContain("[1:v]trim=start_frame=12,setpts=(PTS-STARTPTS)/2,fps=30");
    expect(plan.filter).toContain("alphamerge");
    expect(plan.filter.match(/crop=/g)!.length).toBe(2);
    expect(plan.sources).toEqual([info.path]);
    expect(buildRenderPlan(state, media, new Map(), settings, 2).filter).not.toContain("alphamerge");
  });
});
