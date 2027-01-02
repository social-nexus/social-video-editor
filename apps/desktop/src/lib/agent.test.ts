import { describe, expect, it } from "vitest";
import catalog from "./agentTools.json";
import { AgentError, checkArgs, cutSilences, describeCaptions, describeProject, EDIT_TOOLS, shortId, silenceSources, toolSchema, type AgentContext, type Args, type Schema } from "./agent";
import { ANIMATION_TYPES } from "./animations";
import { COLOR_PRESETS } from "./color";
import { MOTION_PRESETS } from "./effects";
import { BUNDLED_FONTS } from "./fonts";
import { CURVES, KEY_CHANNELS } from "./keyframes";
import { LOOP_TYPES } from "./loops";
import { FRAME_RATES, RESOLUTIONS } from "./render";
import { RATIO_OPTIONS } from "./settings";
import { TEXT_TEMPLATES } from "./text";
import { TRANSITION_TYPES } from "./transitions";
import { VOICE_LEVELS } from "./voice";
import type { MediaItem, TimelineClip, TimelineState } from "../types";

const media: MediaItem[] = [
  { id: "11111111-a", file: null, path: "D:\\v\\praia.mp4", url: "", name: "praia.mp4", kind: "video", size: 1, duration: 10 },
  { id: "22222222-b", file: null, path: "D:\\v\\foto.png", url: "", name: "foto.png", kind: "image", size: 1, duration: null },
  { id: "33333333-c", file: null, path: "D:\\v\\voz.mp3", url: "", name: "voz.mp3", kind: "audio", size: 1, duration: 20 },
];
const clip = (id: string, extra: Partial<TimelineClip> = {}): TimelineClip => ({ id, mediaId: media[0].id, trackId: "v1", start: 0, duration: 4, inPoint: 0, ...extra });
const state = (clips: TimelineClip[] = [], extra: Partial<TimelineState> = {}): TimelineState => ({
  tracks: [{ id: "v1", kind: "video", hidden: false, muted: false, locked: false }, { id: "a1", kind: "audio", hidden: false, muted: false, locked: false }], clips, captions: [], ...extra });
const ctx = (now: TimelineState): AgentContext => ({ state: now, media, playhead: 2, imageDuration: 5 });
const schemaOf = (tool: string): Schema => toolSchema(tool)!;
/** Como no app: confere o pedido e só então executa. */
const run = (tool: string, now: TimelineState, args: Args) => { expect(checkArgs(schemaOf(tool), args)).toBeNull(); return EDIT_TOOLS[tool](ctx(now), args); };

describe("cortar silêncio", () => {
  /** Fala (-20 dB) com pausas (-70 dB). */
  const speech = (seconds: number, pauses: number[][]) => Float32Array.from({ length: seconds * 100 }, (_, index) => pauses.some(([from, to]) => index >= from * 100 && index < to * 100) ? -70 : -20);
  const levels = new Map([[media[0].id, speech(10, [[1, 2], [5, 7]])], [media[2].id, speech(20, [[3, 4], [10, 12]])]]);
  const cut = (now: TimelineState, args: Args) => { expect(checkArgs(schemaOf("cortar_silencio"), args)).toBeNull(); return cutSilences(ctx(now), args, levels); };
  const times = (now: TimelineState, track: string) => now.clips.filter((entry) => entry.trackId === track).map((entry) => [entry.start, entry.duration, entry.inPoint]);
  const voice = clip("aaaa1111", { mediaId: media[2].id, trackId: "a1", duration: 20 });

  it("mantém a pausa pedida e avisa quando ela não existe", () => {
    expect(cut(state([voice]), { clipes: ["aaaa1111"], manter: [3.5] }).cuts).toEqual([{ start: 10.1, end: 11.9 }]);
    expect(() => cut(state([voice]), { clipes: ["aaaa1111"], manter: [8] })).toThrow("Não há pausa em 8 s");
  });
  it("vários clipes num passo só: cada um fecha os próprios espaços", () => {
    const now = state([clip("bbbb2222", { start: 10, duration: 10 }), clip("cccc3333", { duration: 10 })]);
    const next = cut(now, { clipes: ["bbbb2222", "cccc3333"] });
    expect(next.cuts).toHaveLength(4);
    expect(times(next.state, "v1").sort((a, b) => a[0] - b[0])).toEqual([[0, 1.1, 0], [1.1, 3.2, 1.9], [4.3, 3.1, 6.9], [7.4, 1.1, 0], [8.5, 3.2, 1.9], [11.7, 3.1, 6.9]]);
  });
  it("vídeo e o som separado dele são cortados juntos, uma vez só, mesmo se os dois forem pedidos", () => {
    const now = state([clip("bbbb2222", { duration: 10 }), clip("dddd4444", { duration: 10, trackId: "a1" })]);
    const next = cut(now, { clipes: ["bbbb2222", "dddd4444"], respiro: 0.3 });
    expect(next.cuts).toHaveLength(2);
    expect(times(next.state, "a1")).toEqual(times(next.state, "v1"));
  });
  it("avisa do que ficou fora de sincronia, e todas as trilhas corta tudo no mesmo ponto", () => {
    const now = state([voice, clip("bbbb2222", { mediaId: media[1].id, start: 8, duration: 5 })]);
    expect(cut(now, { clipes: ["aaaa1111"] }).text).toContain("foto.png (bbbb2222)");
    const all = cut(now, { clipes: ["aaaa1111"], todas_as_trilhas: true });
    expect(all.text).not.toContain("Atenção");
    expect(times(all.state, "v1")).toEqual([[7.2, 3.2, 0]]);
  });
  it("recusa o que estragaria a fala: clipes ao mesmo tempo, limite alto demais, trilha travada, foto", () => {
    expect(() => cut(state([voice, clip("bbbb2222", { start: 1 })]), { clipes: ["aaaa1111", "bbbb2222"] })).toThrow("ao mesmo tempo");
    expect(() => cut(state([voice]), { clipes: ["aaaa1111"], limite_volume: -10 })).toThrow("inteiro conta como silêncio");
    const locked = state([voice]); locked.tracks[1] = { ...locked.tracks[1], locked: true };
    expect(() => cut(locked, { clipes: ["aaaa1111"] })).toThrow("travada");
    expect(() => silenceSources(ctx(state([clip("ffff6666", { mediaId: media[1].id })])), { clipes: ["ffff6666"] })).toThrow("não tem som");
    expect(cut(state([voice]), { clipes: ["aaaa1111"], pausa_minima: 3 }).text).toContain("Nenhuma pausa");
  });
});

describe("catálogo de ferramentas", () => {
  const clipProps = schemaOf("alterar_clipes").properties!.clipes.items!.properties!;
  const without = (list: unknown[] | undefined) => (list ?? []).filter((value) => value !== "nenhum" && value !== "alternado" && value !== "original").sort();
  const ids = (list: readonly { id: unknown }[]) => list.map((entry) => entry.id).filter((id) => id !== "none").sort();
  it("as opções são as mesmas do editor", () => {
    expect(without(clipProps.transicao.enum)).toEqual(ids(TRANSITION_TYPES));
    expect(without(clipProps.animacao_entrada.enum)).toEqual(ids(ANIMATION_TYPES));
    expect(without(clipProps.movimento.enum)).toEqual(ids(MOTION_PRESETS));
    expect(without(clipProps.cor.enum)).toEqual(ids(COLOR_PRESETS));
    expect(without(clipProps.efeito_continuo.enum)).toEqual(ids(LOOP_TYPES));
    expect(without(clipProps.melhorar_voz.enum)).toEqual(ids(VOICE_LEVELS));
    for (const font of BUNDLED_FONTS) expect(clipProps.fonte.description).toContain(font.family);
    expect(without(schemaOf("adicionar_textos").properties!.textos.items!.properties!.modelo.enum)).toEqual(ids(TEXT_TEMPLATES));
    const keys = schemaOf("definir_keyframes").properties!;
    expect(without(keys.ajuste.enum)).toEqual(ids(KEY_CHANNELS));
    expect(without(keys.pontos.items!.properties!.curva.enum)).toEqual(ids(CURVES));
    expect(schemaOf("mudar_formato").properties!.formato.enum).toEqual(RATIO_OPTIONS);
    expect(schemaOf("exportar_video").properties!.resolucao.enum).toEqual(RESOLUTIONS.map((entry) => entry.id));
    expect(schemaOf("exportar_video").properties!.quadros_por_segundo.enum).toEqual([...FRAME_RATES]);
  });
  it("toda ação de edição tem formato, e nenhum objeto aceita campo desconhecido", () => {
    for (const name of Object.keys(EDIT_TOOLS)) expect(schemaOf(name), name).toBeTruthy();
    const walk = (schema: any): void => { if (schema.type === "object") { expect(schema.additionalProperties).toBe(false); Object.values(schema.properties).forEach(walk); } if (schema.items) walk(schema.items); };
    catalog.tools.forEach((tool) => walk(tool.inputSchema));
  });
});

describe("conferência dos pedidos", () => {
  const bad = (tool: string, args: unknown) => checkArgs(schemaOf(tool), args);
  it("explica o que está errado", () => {
    expect(bad("adicionar_clipes", {})).toBe('Falta "clipes".');
    expect(bad("adicionar_clipes", { clipes: [{ midia: "a", volumee: 1 }] })).toContain('"volumee" não existe em clipes[0]');
    expect(bad("alterar_clipes", { clipes: [{ id: "a", volume: 3 }] })).toBe("clipes[0].volume precisa ficar entre 0 e 1.");
    expect(bad("alterar_clipes", { clipes: [{ id: "a", inicio: "3" }] })).toBe("clipes[0].inicio precisa ser um número.");
    expect(bad("alterar_clipes", { clipes: [{ id: "a", inicio: NaN }] })).toContain("número");
    expect(bad("alterar_clipes", { clipes: [{ id: "a", transicao: "explodir" }] })).toContain("Use: nenhum, dissolve");
    expect(bad("desfazer", { constructor: 1 })).toContain("não existe");
    expect(bad("ver_projeto", [])).toContain("objeto");
  });
});

describe("clipes", () => {
  it("entram em sequência no fim da trilha, cada um na trilha do seu tipo", () => {
    const { state: next } = run("adicionar_clipes", state([clip("aaaa1111")]), { clipes: [
      { midia: "foto.png", movimento: "alternado" }, { midia: "D:/v/praia.mp4", ponto_inicial: 2, velocidade: 2, transicao: "dissolve" }, { midia: "voz.mp3", volume: 0.5 }] });
    expect(next.clips.slice(1).map((c) => [c.trackId, c.start, c.duration, c.inPoint])).toEqual([["v1", 4, 5, 0], ["v1", 9, 4, 2], ["a1", 0, 20, 0]]);
    expect(next.clips[1].motion).toBeTruthy();
    expect(next.clips[2]).toMatchObject({ speed: 2, transition: { type: "dissolve" } });
    expect(next.clips[3].volume).toBe(0.5);
  });
  it("não passam do fim da mídia, e o agente fica sabendo", () => {
    const { state: next, text } = run("adicionar_clipes", state(), { clipes: [{ midia: "praia.mp4", ponto_inicial: 7, duracao: 30 }] });
    expect(next.clips[0].duration).toBe(3);
    expect(text).toContain("a mídia acaba ali");
  });
  it("com inicio, substituem o que está embaixo; por cima vai para outra trilha", () => {
    const now = state([clip("aaaa1111", { duration: 10 })]);
    const over = run("adicionar_clipes", now, { clipes: [{ midia: "foto.png", inicio: 2, duracao: 3 }] });
    expect(over.state.clips.filter((c) => c.trackId === "v1").map((c) => [c.start, c.duration]).sort((a, b) => a[0] - b[0])).toEqual([[0, 2], [2, 3], [5, 5]]);
    expect(over.text).toContain("1 clipe(s) que estavam embaixo");
    const above = run("adicionar_clipes", now, { clipes: [{ midia: "foto.png", inicio: 2, duracao: 3, trilha: "por cima", tamanho: 0.5, x: 0.25 }] });
    expect(above.state.tracks).toHaveLength(3);
    expect(above.state.clips[0]).toBe(now.clips[0]);
    expect(above.state.clips[1].placement).toEqual({ x: 0.25, y: 0, scale: 0.5, rotation: 0 });
  });
  it("trilha nova é uma só por pedido", () => {
    const { state: next } = run("adicionar_clipes", state([clip("aaaa1111")]), { clipes: [{ midia: "foto.png", trilha: "nova" }, { midia: "foto.png", trilha: "nova" }] });
    expect(next.tracks).toHaveLength(3);
    expect(next.clips.slice(1).map((c) => c.start)).toEqual([0, 5]);
  });
  it("mudam várias coisas num pedido, sem encostar no que não foi pedido", () => {
    const now = state([clip("aaaa1111", { duration: 4, color: { brightness: 0.1, contrast: 0, saturation: 0, temperature: 0, sepia: 0 } }), clip("bbbb2222", { start: 4 }), clip("cccc3333", { start: 8 })]);
    const { state: next } = run("alterar_clipes", now, { clipes: [
      { id: "aaaa", contraste: 0.2, rotacao: 270, fade_entrada: 1 }, { id: "bbbb2222", velocidade: 2, transicao: "push-left", duracao_transicao: 1 }] });
    const [a, b, c] = ["aaaa1111", "bbbb2222", "cccc3333"].map((id) => next.clips.find((entry) => entry.id === id)!);
    expect(a).toMatchObject({ color: { brightness: 0.1, contrast: 0.2 }, placement: { rotation: -90 }, fadeIn: 1 });
    expect(b).toMatchObject({ speed: 2, duration: 2, start: 4, transition: { type: "push-left", duration: 1 } });
    expect(c).toBe(now.clips[2]);
    expect(now.clips[0].fadeIn).toBeUndefined();
  });
  it("trocam de lugar no mesmo pedido; em cima um do outro, não", () => {
    const now = state([clip("aaaa1111"), clip("bbbb2222", { start: 4 })]);
    const { state: next } = run("alterar_clipes", now, { clipes: [{ id: "aaaa1111", inicio: 4 }, { id: "bbbb2222", inicio: 0 }] });
    expect(next.clips.map((c) => [c.id, c.start, c.duration]).sort()).toEqual([["aaaa1111", 4, 4], ["bbbb2222", 0, 4]]);
    expect(() => run("alterar_clipes", now, { clipes: [{ id: "aaaa1111", inicio: 2 }, { id: "bbbb2222", inicio: 3 }] })).toThrow("em cima de outro");
  });
  it("avisa quando a transição não tem clipe colado antes", () => {
    const now = state([clip("aaaa1111"), clip("bbbb2222", { start: 5 })]);
    expect(run("alterar_clipes", now, { clipes: [{ id: "bbbb2222", transicao: "dissolve" }] }).text).toContain("só aparece com outro clipe colado");
    expect(run("alterar_clipes", now, { clipes: [{ id: "bbbb2222", inicio: 4, transicao: "dissolve" }] }).text).not.toContain("colado");
  });
  it("recusa o que não faz sentido", () => {
    const now = state([clip("aaaa1111"), clip("eeee5555", { mediaId: media[2].id, trackId: "a1" })]);
    expect(() => run("alterar_clipes", now, { clipes: [{ id: "zzzz", volume: 1 }] })).toThrow(AgentError);
    expect(() => run("alterar_clipes", now, { clipes: [{ id: "aaaa1111", texto: "oi" }] })).toThrow("não é de texto");
    expect(() => run("alterar_clipes", now, { clipes: [{ id: "eeee5555", x: 0.1 }] })).toThrow("só de som");
    expect(() => run("alterar_clipes", now, { clipes: [{ id: "eeee5555", trilha: "V1" }] })).toThrow("não recebe");
    const locked = state([clip("aaaa1111")]); locked.tracks[0] = { ...locked.tracks[0], locked: true };
    expect(() => run("alterar_clipes", locked, { clipes: [{ id: "aaaa1111", volume: 0 }] })).toThrow("travada");
    expect(() => run("remover_clipes", locked, { ids: ["aaaa1111"] })).toThrow("travada");
    // Trilha de vídeo travada: o clipe novo vai para outra, sem mexer nela.
    expect(run("adicionar_clipes", locked, { clipes: [{ midia: "foto.png" }] }).state.tracks).toHaveLength(3);
  });
  it("dividir e remover o meio fecha o buraco", () => {
    let now = run("dividir_clipes", state([clip("aaaa1111", { duration: 10 }), clip("eeee5555", { mediaId: media[2].id, trackId: "a1", duration: 20 })]), { instante: 3, ids: ["aaaa1111"] }).state;
    const middle = now.clips.find((c) => c.trackId === "v1" && c.start === 3)!;
    now = run("dividir_clipes", now, { instante: 5, ids: [shortId(middle.id)] }).state;
    now = run("remover_clipes", now, { ids: [middle.id], fechar_espacos: true }).state;
    expect(now.clips.filter((c) => c.trackId === "v1").map((c) => [c.start, c.duration, c.inPoint])).toEqual([[0, 3, 0], [3, 5, 5]]);
    expect(() => run("dividir_clipes", now, { instante: 50 })).toThrow("Nenhum clipe");
  });
});

describe("textos, keyframes, legendas, trilhas e marcadores", () => {
  it("texto com modelo entra por cima, no playhead, com as mudanças pedidas", () => {
    const { state: next } = run("adicionar_textos", state([clip("aaaa1111", { duration: 10 })]), { textos: [{ texto: "OLÁ", modelo: "impact", cor_texto: "#ff0000", y: -0.3 }] });
    expect(next.tracks).toHaveLength(3);
    expect(next.clips[1]).toMatchObject({ start: 2, duration: 4, placement: { y: -0.3 }, text: { content: "OLÁ", style: { font: "Anton", color: "#ff0000" } } });
    expect(next.clips[1].animIn).toBeTruthy();
  });
  it("keyframes trocam os do ajuste e passam a mandar nele", () => {
    const now = state([clip("aaaa1111", { volume: 0.5 })]);
    const zoom = run("definir_keyframes", now, { clipe: "aaaa1111", ajuste: "scale", pontos: [{ t: 2, valor: 2 }, { t: 0, valor: 1, curva: "linear" }] }).state;
    expect(zoom.clips[0].keys!.scale).toEqual([{ t: 0, v: [1], c: [0, 0, 1, 1] }, { t: 2, v: [2], c: [0.42, 0, 0.58, 1] }]);
    expect(() => run("alterar_clipes", zoom, { clipes: [{ id: "aaaa1111", tamanho: 1 }] })).toThrow("definir_keyframes");
    expect(run("definir_keyframes", now, { clipe: "aaaa1111", ajuste: "volume", pontos: [{ t: 0, valor: 1 }] }).state.clips[0].volume).toBeUndefined();
    expect(run("definir_keyframes", zoom, { clipe: "aaaa1111", ajuste: "scale", pontos: [] }).state.clips[0].keys).toBeUndefined();
    expect(() => run("definir_keyframes", now, { clipe: "aaaa1111", ajuste: "scale", pontos: [{ t: 9, valor: 1 }] })).toThrow("passa do fim");
    expect(() => run("definir_keyframes", now, { clipe: "aaaa1111", ajuste: "position", pontos: [{ t: 0, x: 1 }] })).toThrow("x e y");
  });
  it("legendas: adiciona em ordem, corrige e não deixa duas juntas", () => {
    let now = run("editar_legendas", state(), { adicionar: [{ inicio: 3, fim: 5, texto: "dois" }, { inicio: 0, fim: 3.5, texto: "um" }] }).state;
    expect(now.captions.map((c) => [c.start, c.end, c.text])).toEqual([[0, 3, "um"], [3, 5, "dois"]]);
    now = run("editar_legendas", now, { alterar: [{ id: now.captions[0].id, texto: "Um!" }], remover: [now.captions[1].id] }).state;
    expect(describeCaptions(now)).toMatchObject([{ inicio: 0, fim: 3, texto: "Um!" }]);
    expect(run("editar_legendas", now, { apagar_todas: true, adicionar: [{ inicio: 1, fim: 2, texto: "x" }] }).state.captions).toHaveLength(1);
    expect(() => run("editar_legendas", now, { adicionar: [{ inicio: 4, fim: 4, texto: "x" }] })).toThrow("sem duração");
    expect(() => run("editar_legendas", now, {})).toThrow("Diga o que fazer");
  });
  it("trilha de voz, volume e marcadores", () => {
    const now = run("alterar_trilhas", state(), { trilhas: [{ trilha: "a1", voz: true, volume: 0.8 }, { trilha: "V1", oculta: true }] }).state;
    expect(now.tracks[1]).toMatchObject({ volume: 0.8, ducking: { amount: 0.25 } });
    expect(now.tracks[0].hidden).toBe(true);
    const marked = run("editar_marcadores", now, { adicionar: [{ instante: 5, nome: "Refrão" }, { instante: 1 }] }).state;
    expect(marked.markers!.map((m) => m.time)).toEqual([1, 5]);
    expect(run("editar_marcadores", marked, { remover: [marked.markers![0].id] }).state.markers).toHaveLength(1);
  });
});

it("o projeto descrito usa os nomes que o agente usa para mudar", () => {
  const now = state([clip("aaaa1111", { start: 1, speed: 2, fit: "cover", animIn: { type: "fade", duration: 1 } }), clip("bbbb2222", { start: 20 })]);
  const seen = describeProject(ctx(now), { nome: "Teste" }, { ate: 10 }) as any;
  expect(seen).toMatchObject({ nome: "Teste", duracao: 24, trilhas: [{ trilha: "V1" }, { trilha: "A1" }] });
  expect(seen.clipes).toEqual([{ id: "aaaa1111", trilha: "V1", tipo: "video", nome: "praia.mp4", inicio: 1, duracao: 4, fim: 5, velocidade: 2, encaixe: "cover", animacao_entrada: "fade" }]);
  const props = schemaOf("alterar_clipes").properties!.clipes.items!.properties!;
  for (const key of Object.keys(seen.clipes[0])) if (!["tipo", "nome", "fim"].includes(key)) expect(props[key], key).toBeTruthy();
});
