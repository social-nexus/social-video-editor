import { expect, it } from "vitest";
import { describeReference, findScenes, MAX_STRIPS, nearestRatio, planStrips, sheetLayout, type FrameScore, type Scene } from "./reference";

/** 30 quadros por segundo; cortes nos instantes dados. */
const video = (seconds: number, cuts: number[], change = 1): FrameScore[] => Array.from({ length: Math.round(seconds * 30) }, (_, index): FrameScore => {
  const cut = cuts.some((time) => Math.round(time * 30) === index);
  return [index / 30, cut ? 40 : 0.2, cut ? 41 : change];
});

it("separa as cenas pelos cortes e mede o movimento sem contar o quadro do corte", () => {
  const scenes = findScenes(video(6, [2, 3.5]), 6);
  expect(scenes.map((scene) => [scene.from, scene.to, scene.movement])).toEqual([[0, 2, "leve"], [2, 3.5, "leve"], [3.5, 6, "leve"]]);
  expect(findScenes(video(3, [], 0), 3)).toEqual([{ from: 0, to: 3, movement: "parada" }]);
  expect(findScenes(video(3, [], 12), 3)[0].movement).toBe("forte");
});

it("um clarão não vira várias cenas, e a subida de um corte conta uma vez só", () => {
  expect(findScenes(video(4, [2, 2.1]), 4)).toHaveLength(2);
  const frames = video(2, []);
  frames[30][1] = 12; frames[31][1] = 35;
  expect(findScenes(frames, 2).map((scene) => scene.from)).toEqual([0, 1.033]);
  expect(findScenes([], 2)).toEqual([]);
});

it("tira começo, meio e fim de cada cena; cena longa ganha mais imagens", () => {
  const scenes: Scene[] = [{ from: 0, to: 1, movement: "leve" }, { from: 1, to: 9, movement: "leve" }];
  const { strips, covered } = planStrips(scenes);
  expect(covered).toBe(2);
  expect(strips).toEqual([{ scene: 1, times: [0.1, 0.5, 0.9] }, { scene: 2, times: [1.1, 3, 4.9] }, { scene: 2, times: [5.1, 7, 8.9] }]);
});

it("vídeo com cenas demais: nunca passa do limite e diz de onde continuar", () => {
  const many = Array.from({ length: 70 }, (_, index): Scene => ({ from: index, to: index + 1, movement: "leve" }));
  expect(planStrips(many)).toMatchObject({ covered: MAX_STRIPS });
  expect(planStrips(many).strips).toHaveLength(MAX_STRIPS);
  const long = Array.from({ length: 30 }, (_, index): Scene => ({ from: index * 12, to: index * 12 + 12, movement: "leve" }));
  const plan = planStrips(long);
  expect(plan.covered).toBe(30);
  expect(plan.strips.length).toBeLessThanOrEqual(MAX_STRIPS);
  const details = { width: 1080, height: 1920, fps: 30, duration: 200, hasVideo: true, hasAudio: true, channels: 2, sampleRate: 48000, timecode: null };
  const info = describeReference(details, many, 0, 70, MAX_STRIPS);
  expect(info).toMatchObject({ formato: "9:16", cortes: 69, duracao_media_das_cenas: 1, trecho_lido: [0, 70] });
  expect(info.continua).toContain("inicio 70");
  expect(info.imagens).toContain("inicio 48");
});

it("formato mais parecido e folhas que o agente enxerga sem encolher", () => {
  expect([[1080, 1920], [1920, 1080], [1080, 1350], [1000, 1000]].map(([w, h]) => nearestRatio(w, h))).toEqual(["9:16", "16:9", "4:5", "1:1"]);
  for (const aspect of [9 / 16, 1, 16 / 9, 21 / 9]) {
    const { width, height, label, gap, columns, rows } = sheetLayout(aspect);
    expect(columns * (width * 3 + gap)).toBeLessThanOrEqual(1536);
    expect(rows * (height + label + gap)).toBeLessThanOrEqual(1536);
  }
});
