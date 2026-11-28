import { describe, expect, it } from "vitest";
import type { TimelineClip, TimelineState } from "../types";
import { clipAnimationAt } from "./animations";
import { LOOP_TYPES, loopExpr, loopState, makeLoop, validLoop } from "./loops";
import { clipTransformExpr } from "./renderMotion";
import { DEFAULT_TEXT_STYLE, makeText, TEXT_TEMPLATES, templateClip, textLabel, typedChars, typewriterSteps, validText, validTextStyle } from "./text";
import { buildRenderPlan, clipsWithoutFile, type TextRender } from "./render";

function evaluate(expr: string, t: number): number {
  const F = { clip: (v: number, a: number, b: number) => Math.min(b, Math.max(a, v)), pow: Math.pow, min: Math.min, max: Math.max, sin: Math.sin, cos: Math.cos };
  const js = expr.replace(/\b(clip|pow|min|max|sin|cos)\(/g, "F.$1(");
  return new Function("F", "t", `return ${js};`)(F, t);
}

describe("efeitos contínuos", () => {
  it("exportação = preview, em vários instantes", () => {
    for (const { id } of LOOP_TYPES) {
      const loop = makeLoop(id, 1.3, 0.8);
      const expr = loopExpr(loop);
      for (const t of [0, 0.07, 0.33, 0.5, 1.21, 2.9, 7.77]) {
        const want = loopState(loop, t);
        for (const key of ["opacity", "scale", "x", "y"] as const) expect(evaluate(expr[key], t), `${id} ${key} t=${t}`).toBeCloseTo(want[key], 4);
      }
    }
  });
  it("começa parado (sem pulo no primeiro quadro)", () => {
    for (const { id } of LOOP_TYPES) {
      const s = loopState(makeLoop(id), 0);
      expect(s.scale).toBeCloseTo(1, 6); expect(s.opacity).toBeCloseTo(1, 6);
      expect(Math.abs(s.y)).toBeLessThan(1e-9);
    }
  });
  it("soma-se à animação de entrada no clipe todo", () => {
    const clip: TimelineClip = { id: "c", mediaId: "", trackId: "v", start: 2, duration: 4, inPoint: 0, loop: makeLoop("pulse"), animIn: { type: "fade", duration: 0.5 } };
    const expr = clipTransformExpr(clip)!;
    for (const t of [0.1, 0.4, 1.3, 3.9]) {
      const want = clipAnimationAt(clip, clip.start + t);
      expect(evaluate(expr.scale, t)).toBeCloseTo(want.scale, 3);
      expect(evaluate(expr.opacity, t)).toBeCloseTo(want.opacity, 3);
    }
  });
  it("valida o que vem do arquivo", () => {
    expect(validLoop({ type: "xx" })).toBeNull();
    expect(validLoop({ type: "float", speed: 99, strength: -1 })).toEqual({ type: "float", speed: 4, strength: 0.1 });
  });
});

describe("textos", () => {
  it("estilo inválido volta ao padrão; peso cai no mais próximo da fonte", () => {
    expect(validTextStyle({})).toEqual(DEFAULT_TEXT_STYLE);
    const s = validTextStyle({ font: "Anton", weight: 900, color: "red", size: 99 });
    expect(s.weight).toBe(400);
    expect(s.color).toBe("#ffffff");
    expect(s.size).toBe(40);
    expect(validText({ content: 3 })).toBeNull();
  });
  it("máquina de escrever: letras por tempo, quebras de linha não contam", () => {
    const text = { ...makeText("ab\ncd"), typewriter: 2 };
    expect(typewriterSteps(text)).toBe(4);
    expect(typedChars(text, 0)).toBe(0);
    expect(typedChars(text, 0.5)).toBe(1);
    expect(typedChars(text, 1.99)).toBe(3);
    expect(typedChars(text, 2)).toBe(Infinity);
    expect(typedChars(makeText("x"), 0)).toBe(Infinity);
  });
  it("modelos são válidos e o nome do clipe é a primeira linha", () => {
    for (const template of TEXT_TEMPLATES) expect(validText(templateClip(template).text)).toEqual(templateClip(template).text);
    expect(textLabel(makeText("\n  Olá  \nmundo"))).toBe("Olá");
  });
});

describe("textos na exportação", () => {
  const state = (extra: Partial<TimelineClip> = {}): TimelineState => ({
    tracks: [{ id: "v1", kind: "video", hidden: false, muted: false, locked: false }],
    clips: [{ id: "t1", mediaId: "", trackId: "v1", start: 1, duration: 3, inPoint: 0, text: makeText("Oi"), ...extra }],
    captions: [],
  });
  const settings = { width: 1080, height: 1920, fps: 30, crf: 21, preset: "medium" };
  it("sem o PNG preparado, o texto fica de fora sem avisar vídeo preto", () => {
    const plan = buildRenderPlan(state(), [], new Map(), settings, 4);
    expect(plan.inputs).toEqual([]);
    expect(plan.warnings).toEqual([]);
    expect(clipsWithoutFile(state().clips, [])).toEqual([]);
  });
  it("vira uma imagem do tamanho do quadro; o aumento desenhado sai da posição", () => {
    const texts = new Map<string, TextRender>([["t1", { path: "C:/tmp/t0.png", scale: 2 }]]);
    const plan = buildRenderPlan(state({ placement: { x: 0.1, y: 0, scale: 2, rotation: 0 } }), [], new Map(), settings, 4, null, texts);
    expect(plan.inputs).toEqual(["-loop", "1", "-framerate", "30", "-t", "3", "-i", "C:/tmp/t0.png"]);
    expect(plan.sources).toEqual([]);
    expect(plan.filter).not.toContain("scale=2160");
  });
  it("máquina de escrever: sequência de quadros que segura o último", () => {
    const texts = new Map<string, TextRender>([["t1", { path: "C:/tmp/t0_%04d.png", rate: 4, scale: 1 }]]);
    const plan = buildRenderPlan(state(), [], new Map(), settings, 4, null, texts);
    expect(plan.inputs).toEqual(["-framerate", "4", "-start_number", "0", "-i", "C:/tmp/t0_%04d.png"]);
    expect(plan.filter).toContain("tpad=stop_mode=clone:stop_duration=3,trim=duration=3");
  });
});
