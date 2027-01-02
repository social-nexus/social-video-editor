import { describe, expect, it, vi } from "vitest";
import { AgentHost, type EditorApi } from "./agentHost";
import type { ExportRequest } from "../components/ExportDialog";
import { emptyHistory, record, undo } from "./history";
import type { MediaItem, TimelineState } from "../types";

const item = (id: string, name: string, kind: MediaItem["kind"], duration: number | null): MediaItem => ({ id, file: null, path: `D:\\v\\${name}`, url: "", name, kind, size: 1, duration });
const empty = (): TimelineState => ({ tracks: [{ id: "v1", kind: "video", hidden: false, muted: false, locked: false }, { id: "a1", kind: "audio", hidden: false, muted: false, locked: false }], clips: [], captions: [] });

/** Fala (-20 dB) com pausas (-70 dB). */
const speech = (seconds: number, pauses: number[][]) => Float32Array.from({ length: seconds * 100 }, (_, index) => pauses.some(([from, to]) => index >= from * 100 && index < to * 100) ? -70 : -20);

/** Editor de mentira, com histórico de verdade. */
function setup(extra: Partial<EditorApi> = {}) {
  let history = emptyHistory<TimelineState>();
  const disk = [item("img1aaaa", "0-00.png", "image", null), item("img2bbbb", "0-03.png", "image", null), item("snd1cccc", "voz.mp3", "audio", 8)];
  const api: EditorApi = {
    screen: "editor", state: empty(), media: [], playhead: 0, imageDuration: 5, ratio: "9:16", projectName: "Teste", projectPath: null, dirty: false, blockedBy: null,
    startProject: vi.fn(() => { api.screen = "editor"; }),
    edit: (next) => { history = record(history, api.state); api.state = next; },
    undo: () => { const back = undo(history, api.state)!; history = back.history; api.state = back.present; },
    setRatio: (ratio) => { api.ratio = ratio; }, movePlayhead: (at) => { api.playhead = at; },
    importPaths: async (paths) => { api.media = [...api.media, ...disk.filter((entry) => paths.includes(entry.path!))]; },
    listFolder: async () => disk.map((entry) => entry.path!), exists: async (path) => disk.some((entry) => entry.path === path) || path === "D:\\v\\velho.mp4",
    save: vi.fn(async (path) => path ?? "D:\\v\\escolhido.sveproj"), startExport: vi.fn(), frame: async (at) => `quadro-${at}`,
    levels: async () => speech(8, [[2, 4]]),
    analyzeReference: async (_path, start) => ({ info: { cortes: 3, inicio: start }, sheets: ["folha"] }), referenceFrames: async (_path, times) => times.map((time) => time > 50 ? "" : `ref-${time}`), ...extra,
  };
  const host = new AgentHost(() => api);
  const call = async (tool: string, args: object = {}) => { const result = await host.handle(tool, args); return { error: Boolean(result.isError), text: result.content.map((part) => part.type === "text" ? part.text : part.data).join("\n") }; };
  /** Responde à aprovação assim que ela aparece. */
  const reply = async (ok: boolean) => { await vi.waitFor(() => expect(host.getSnapshot().approval).toBeTruthy()); const { approval } = host.getSnapshot(); approval!.answer(ok); return approval!; };
  return { api, host, call, reply };
}

describe("montagem por instruções", () => {
  it("da tela inicial: começa um projeto, importa a pasta e monta com a narração num passo só", async () => {
    const { api, call } = setup({ screen: "home" });
    expect((await call("adicionar_clipes", { clipes: [{ midia: "x" }] })).text).toContain("tela inicial");
    const done = await call("montagem_automatica", { pasta: "D:\\v", formato: "16:9" });
    expect(done).toMatchObject({ error: false });
    expect(done.text).toContain('com a narração "voz.mp3"');
    expect(api.ratio).toBe("16:9");
    expect(api.state.clips.map((clip) => [clip.trackId, clip.start, clip.duration])).toEqual([["v1", 0, 3], ["v1", 3, 5], ["a1", 0, 8]]);
    expect((await call("desfazer")).error).toBe(false);
    expect(api.state.clips).toHaveLength(0);
  });
  it("importa só arquivos que existem, com caminho completo e deste computador", async () => {
    const { api, call } = setup();
    expect((await call("importar_midias", { caminhos: ["D:\\v\\nada.png"] })).text).toContain("Não encontrei");
    expect((await call("importar_midias", { caminhos: ["voz.mp3"] })).text).toContain("caminho completo");
    expect((await call("importar_midias", { caminhos: ["\\\\outro\\pasta\\a.png"] })).text).toContain("caminho de rede");
    expect(api.media).toHaveLength(0);
    expect((await call("importar_midias", { caminhos: ["D:\\v\\voz.mp3"] })).text).toContain('"duracao":8');
  });
});

it("a referência é só lida: vale na tela inicial, com janela aberta, e não entra no projeto", async () => {
  const { api, call } = setup({ screen: "home", blockedBy: "Exportar" });
  expect((await call("analisar_referencia", { arquivo: "D:\\v\\velho.mp4", inicio: 180 })).text).toBe('{"cortes":3,"inicio":180}\nfolha');
  expect((await call("ver_referencia", { arquivo: "D:\\v\\velho.mp4", instantes: [1, 99] })).text).toBe("1 s da referência\nref-1\n99 s: a referência não tem imagem nesse instante.");
  expect((await call("analisar_referencia", { arquivo: "D:\\v\\sumiu.mp4" })).text).toContain("Não encontrei");
  expect((await call("analisar_referencia", { arquivo: "\\\\rede\\a.mp4" })).text).toContain("caminho de rede");
  expect([api.screen, api.media.length, api.startProject]).toMatchObject(["home", 0, expect.any(Function)]);
  expect(api.startProject).not.toHaveBeenCalled();
});

describe("desfazer", () => {
  it("nunca desfaz o que a pessoa fez", async () => {
    const { api, call } = setup();
    await call("editar_marcadores", { adicionar: [{ instante: 1 }] });
    await call("editar_marcadores", { adicionar: [{ instante: 2 }] });
    expect((await call("desfazer")).error).toBe(false);
    expect(api.state.markers).toHaveLength(1);
    api.edit({ ...api.state, captions: [{ id: "x", start: 0, end: 1, text: "da pessoa" }] });
    expect(await call("desfazer")).toMatchObject({ error: true });
    expect(api.state.captions).toHaveLength(1);
  });
});

describe("cortar silêncio", () => {
  const talk = (): TimelineState => ({ ...empty(), clips: [{ id: "fala", mediaId: "snd1cccc", trackId: "a1", start: 0, duration: 8, inPoint: 0 }] });
  it("só ver não muda nada; cortar é um passo só, leva o playhead junto e se desfaz", async () => {
    const { api, call } = setup({ state: talk(), media: [item("snd1cccc", "voz.mp3", "audio", 8)], playhead: 6 });
    const before = api.state;
    expect((await call("cortar_silencio", { clipes: ["fala"], so_ver: true })).text).toContain("2.1–3.9");
    expect(api.state).toBe(before);
    expect((await call("desfazer")).error).toBe(true);
    expect((await call("cortar_silencio", { clipes: ["fala"] })).text).toContain("1 pausa(s), 1,8 s a menos");
    expect(api.state.clips.map((clip) => [clip.start, clip.duration, clip.inPoint])).toEqual([[0, 2.1, 0], [2.1, 4.1, 3.9]]);
    expect(api.playhead).toBe(4.2);
    await call("desfazer");
    expect(api.state.clips).toEqual(before.clips);
  });
  it("enquanto lê o som, a pessoa editou: corta a timeline de agora", async () => {
    const { api, call } = setup({ state: talk(), media: [item("snd1cccc", "voz.mp3", "audio", 8)] });
    api.levels = async () => { api.edit({ ...api.state, clips: [{ ...api.state.clips[0], start: 10 }] }); return speech(8, [[2, 4]]); };
    await call("cortar_silencio", { clipes: ["fala"] });
    expect(api.state.clips.map((clip) => clip.start)).toEqual([10, 12.1]);
  });
});

describe("aprovações", () => {
  it("salvar só acontece depois do sim", async () => {
    const { api, host, call, reply } = setup();
    const no = call("salvar_projeto", { arquivo: "D:\\v\\novo.sveproj" });
    expect((await reply(false)).lines[0]).toBe("D:\\v\\novo.sveproj");
    expect((await no).text).toContain("não aprovou");
    expect(api.save).not.toHaveBeenCalled();
    const yes = call("salvar_projeto");
    await reply(true);
    expect((await yes).text).toContain("escolhido.sveproj");
    expect(host.getSnapshot().approval).toBeNull();
  });
  it("com um pedido na tela, nada muda até a pessoa responder", async () => {
    const { api, host, call, reply } = setup({ state: { ...empty(), clips: [{ id: "c", mediaId: "img1aaaa", trackId: "v1", start: 0, duration: 3, inPoint: 0 }] } });
    const pending = call("mudar_formato", { formato: "1:1" });
    await vi.waitFor(() => expect(host.getSnapshot().approval).toBeTruthy());
    expect((await call("editar_marcadores", { adicionar: [{ instante: 1 }] })).text).toContain("ainda não respondeu");
    expect((await call("ver_andamento")).text).toContain("Esperando a pessoa");
    expect(api.ratio).toBe("9:16");
    await reply(true);
    expect((await pending).text).toContain("1:1");
    expect(api.ratio).toBe("1:1");
  });
  it("exportar avisa do arquivo que já existe e conta como está indo", async () => {
    const { api, call, reply } = setup({ state: { ...empty(), clips: [{ id: "c", mediaId: "img1aaaa", trackId: "v1", start: 0, duration: 3, inPoint: 0 }] } });
    expect((await call("exportar_video", { arquivo: "D:\\v\\filme.avi" })).text).toContain(".mp4");
    const started = call("exportar_video", { arquivo: "D:\\v\\velho.mp4", resolucao: 720 });
    expect((await reply(true)).warning).toContain("já existe");
    const request = vi.mocked(api.startExport).mock.calls[0][0] as ExportRequest;
    expect(request).toMatchObject({ output: "D:\\v\\velho.mp4", settings: { resolution: 720 } });
    request.onStatus({ stage: "rendering", progress: 0.42 });
    expect((await started).text).toBe("Exportando: 42%");
    expect((await call("salvar_projeto")).text).toContain("em andamento");
    request.onStatus({ stage: "done", output: "D:\\v\\velho.mp4", seconds: 3 });
    expect((await call("ver_andamento", { esperar: 5 })).text).toContain("Vídeo exportado em 3 s");
    // A janela de exportar fecha depois: não vira "cancelado".
    request.onStatus({ stage: "cancelled" });
    expect((await call("ver_andamento")).text).toContain("Vídeo exportado");
  });
  it("janela aberta no editor segura as mudanças, mas não a leitura", async () => {
    const { call } = setup({ blockedBy: "Exportar" });
    expect((await call("editar_marcadores", { adicionar: [{ instante: 1 }] })).text).toContain('"Exportar" aberta');
    expect((await call("ver_projeto")).error).toBe(false);
  });
  it("desligar recusa o que estava esperando", async () => {
    const { api, host, call } = setup();
    const pending = call("salvar_projeto");
    await vi.waitFor(() => expect(host.getSnapshot().approval).toBeTruthy());
    await host.set(false);
    expect((await pending).text).toContain("não aprovou");
    expect(api.save).not.toHaveBeenCalled();
  });
});

it("pedidos errados voltam com a explicação e ficam no histórico", async () => {
  const { host, call } = setup();
  expect((await call("apagar_tudo")).error).toBe(true);
  expect((await call("ver_quadro", { instantes: [1] })).text).toContain("vazia");
  expect(host.getSnapshot().log.every((entry) => !entry.ok)).toBe(true);
});
