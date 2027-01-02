import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ExportRequest, ExportStatus } from "../components/ExportDialog";
import type { MediaItem, TimelineState } from "../types";
import { AgentError, captionSpeech, captionsOver, checkArgs, cutSilences, describeCaptions, describeProject, EDIT_TOOLS, endOf, findMedia, silenceSources, speechClips, toolSchema, type Args } from "./agent";
import { applyPlan, planAssembly, type AssemblyItem } from "./autoassemble";
import { timeAfterCuts } from "./silence";
import { speechRanges, type SpeechRange } from "./speech";
import type { SpeechWord } from "./speechCore";
import { formatTimecode } from "./time";

/**
 * Assistente de IA: recebe os pedidos do agente (vindos do agent.rs), executa no editor e responde.
 * Desligado por padrão. Mudar a timeline é direto e pode ser desfeito; salvar, exportar e mudar o formato
 * de um projeto com clipes esperam a pessoa aprovar na tela.
 */

/** O que o editor empresta ao Assistente (sempre a versão do último desenho da tela). */
export type EditorApi = {
  screen: "home" | "editor"; state: TimelineState; media: MediaItem[]; playhead: number; imageDuration: number;
  ratio: string; projectName: string; projectPath: string | null; dirty: boolean;
  /** Janela aberta que impede mudanças (null = livre). */
  blockedBy: string | null;
  startProject: () => void;
  edit: (next: TimelineState) => void;
  undo: () => void;
  setRatio: (ratio: string) => void;
  movePlayhead: (seconds: number) => void;
  /** Importa e espera medir as durações. */
  importPaths: (paths: string[]) => Promise<unknown>;
  listFolder: (folder: string) => Promise<string[]>;
  exists: (path: string) => Promise<boolean>;
  /** Salva (null = a pessoa escolhe onde) e devolve o arquivo, ou null se ela desistiu. */
  save: (path: string | null) => Promise<string | null>;
  startExport: (request: ExportRequest) => void;
  frame: (at: number) => Promise<string>;
  /** Volume da mídia em dB, 100 medidas por segundo. */
  levels: (item: MediaItem) => Promise<Float32Array>;
  /** Transcrição neste computador. "download" devolve falso, e "transcribe" null, se foi cancelado. */
  speech: {
    bytes: number; ready: () => Promise<boolean>; download: (progress: (share: number) => void) => Promise<boolean>; cancel: () => void;
    transcribe: (ranges: SpeechRange[], language: string | null, progress: (share: number) => void) => Promise<{ words: Map<string, SpeechWord[]>; language: string } | null>;
  };
  analyzeReference: (path: string, start: number) => Promise<{ info: object; sheets: string[] }>;
  referenceFrames: (path: string, times: number[]) => Promise<string[]>;
};

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type ToolResult = { content: Content[]; isError?: boolean };
export type Approval = { id: number; title: string; lines: string[]; warning?: string; confirm: string; answer: (ok: boolean) => void };
export type LogEntry = { id: number; at: number; text: string; ok: boolean };
type Job = { stage: "waiting" | "running" | "done" | "refused" | "error"; text: string };

/** Trabalho demorado do agente que a pessoa pode acompanhar e cancelar. */
export type Task = { text: string; cancel: () => void };

export type HostSnapshot = { on: boolean; error: string | null; approval: Approval | null; task: Task | null; log: LogEntry[] };

export const AGENT_KEY = "sve.agent";
const MAX_LOG = 100;
/** Os agentes costumam desistir de uma resposta em 60 s: a aprovação responde antes e continua na tela. */
const WAIT = 40_000;
const CHANGES = new Set([...Object.keys(EDIT_TOOLS), "importar_midias", "montagem_automatica", "cortar_silencio", "legendas_da_fala", "mudar_formato", "salvar_projeto", "exportar_video", "desfazer"]);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] });
const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Caminho completo neste computador. De rede, não: só abrir já manda dados para o outro computador. */
function localPath(path: string, extension?: string): string {
  if (/^(\\\\|\/\/)/.test(path)) throw new AgentError(`"${path}" é um caminho de rede. Peça para a pessoa fazer isso pelo editor.`);
  if (!/^([a-z]:[\\/]|\/)/i.test(path)) throw new AgentError(`Use o caminho completo do arquivo (recebi "${path}").`);
  if (extension && !path.toLowerCase().endsWith(extension)) throw new AgentError(`O arquivo precisa terminar em ${extension}.`);
  return path;
}

export class AgentHost {
  private snapshot: HostSnapshot = { on: false, error: null, approval: null, task: null, log: [] };
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private switching: Promise<void> = Promise.resolve();
  private job: Job | null = null;
  /** Resultados das mudanças do agente, para o "desfazer" nunca mexer no que a pessoa fez. */
  private mine: TimelineState[] = [];
  private next = 1;
  private unlisten: (() => void) | null = null;

  constructor(private api: () => EditorApi) {}

  // ---- Tela -----------------------------------------------------------------------
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.snapshot;
  private show(change: Partial<HostSnapshot>) { this.snapshot = { ...this.snapshot, ...change }; this.listeners.forEach((listener) => listener()); }
  private note(line: string, ok = true) { this.show({ log: [{ id: this.next++, at: Date.now(), text: line, ok }, ...this.snapshot.log].slice(0, MAX_LOG) }); }

  // ---- Liga e desliga ---------------------------------------------------------------
  /** Liga ou desliga (um de cada vez: no desenvolvimento a tela monta duas vezes). */
  set(on: boolean): Promise<void> {
    this.switching = this.switching.then(() => on ? this.start() : this.stop()).catch(() => undefined);
    return this.switching;
  }

  private async start() {
    if (this.snapshot.on) return;
    if (!inTauri()) { this.show({ error: "O Assistente só funciona no aplicativo." }); return; }
    try {
      this.unlisten = await listen<{ id: number; tool: string; args: unknown }>("agent-call", ({ payload }) => {
        void this.handle(payload.tool, payload.args).then((result) => invoke("agent_reply", { id: payload.id, result }));
      });
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      await invoke("agent_start", { token });
      this.show({ on: true, error: null });
    } catch (error) {
      this.unlisten?.();
      this.unlisten = null;
      this.show({ on: false, error: String(error) });
    }
  }

  private async stop() {
    this.unlisten?.();
    this.unlisten = null;
    this.snapshot.approval?.answer(false);
    this.snapshot.task?.cancel();
    if (this.snapshot.on) await invoke("agent_stop");
    this.show({ on: false, error: null });
  }

  // ---- Pedidos -----------------------------------------------------------------------
  async handle(tool: string, args: unknown): Promise<ToolResult> {
    try {
      const schema = toolSchema(tool);
      if (!schema) throw new AgentError(`Ferramenta desconhecida: ${tool}.`);
      const problem = checkArgs(schema, args ?? {});
      if (problem) throw new AgentError(problem);
      if (tool === "ver_andamento") return await this.follow(((args as Args).esperar ?? 0) * 1000);
      // Um de cada vez, na ordem em que chegaram. As aprovações esperam fora da fila.
      const result = this.queue.then(() => this.run(tool, (args ?? {}) as Args));
      this.queue = result.catch(() => undefined);
      const done = await result;
      return done === "job" ? await this.follow(WAIT) : done;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.note(message, false);
      return { ...text(message), isError: true };
    }
  }

  private async run(tool: string, args: Args): Promise<ToolResult | "job"> {
    const api = this.api();
    if (CHANGES.has(tool)) {
      if (this.job?.stage === "waiting") throw new AgentError("A pessoa ainda não respondeu ao último pedido de aprovação. Use ver_andamento.");
      if (this.snapshot.task) throw new AgentError("A transcrição da fala ainda está em andamento. Acompanhe com ver_andamento e mude o projeto depois.");
      if (api.blockedBy) throw new AgentError(`A pessoa está com a janela "${api.blockedBy}" aberta no editor. Tente de novo quando ela fechar.`);
    }
    // A referência é só lida e não faz parte do projeto: vale em qualquer tela.
    if (tool === "analisar_referencia" || tool === "ver_referencia") return this.reference(tool, args);
    const starts = tool === "importar_midias" || tool === "montagem_automatica";
    if (api.screen === "home" && !starts)
      return text("Nenhum projeto aberto: o editor está na tela inicial. importar_midias ou montagem_automatica começam um projeto novo; para abrir um que já existe, peça à pessoa.");

    if (EDIT_TOOLS[tool]) {
      const { state, text: said } = EDIT_TOOLS[tool](this.context(), args);
      await this.change(state, said.split("\n")[0]);
      return text(said);
    }
    switch (tool) {
      case "ver_projeto":
        return text(JSON.stringify(describeProject(api, { nome: api.projectName, formato: api.ratio, arquivo: api.projectPath ?? "(ainda não foi salvo)", alteracoes_sem_salvar: api.dirty }, args)));
      case "ver_legendas": return text(JSON.stringify(describeCaptions(api.state, args)));
      case "ver_quadro": return this.frames(args.instantes);
      case "mover_playhead": api.movePlayhead(args.instante); return text(`Playhead em ${formatTimecode(args.instante)}.`);
      case "importar_midias": return this.import(args.caminhos);
      case "cortar_silencio": return this.silence(args);
      case "legendas_da_fala": return this.captions(args);
      case "montagem_automatica": return this.assemble(args);
      case "desfazer": return this.undo();
      case "mudar_formato": return this.format(args.formato);
      case "salvar_projeto": return this.save(args);
      case "exportar_video": return this.export(args);
      default: throw new AgentError(`Ferramenta desconhecida: ${tool}.`);
    }
  }

  private async change(state: TimelineState, said?: string) {
    const before = this.api().state;
    if (state === before) return;
    this.api().edit(state);
    // Lembra só a sequência sem nada da pessoa no meio.
    this.mine = [...(this.mine[this.mine.length - 1] === before ? this.mine : []), state].slice(-100);
    if (said) this.note(said);
    await sleep(0);
  }

  private context() { const { state, media, playhead, imageDuration } = this.api(); return { state, media, playhead, imageDuration }; }

  private async silence(args: Args): Promise<ToolResult> {
    const levels = new Map(await Promise.all(silenceSources(this.context(), args).map(async (item) => [item.id, await this.api().levels(item)] as const)));
    // Ler o som demora: vale a timeline de agora, e a pessoa pode ter aberto uma janela.
    if (this.api().blockedBy) throw new AgentError(`A pessoa abriu a janela "${this.api().blockedBy}" no editor. Tente de novo quando ela fechar.`);
    const { state, text: said, cuts } = cutSilences(this.context(), args, levels);
    if (state === this.api().state) { this.note(`Procurou silêncio: ${cuts.length} pausa(s)`); return text(said); }
    const playhead = timeAfterCuts(this.api().playhead, cuts);
    await this.change(state, said.split("\n")[0]);
    this.api().movePlayhead(playhead);
    return text(said);
  }

  /** Legendas a partir da fala: demora, então corre como um pedido acompanhado por ver_andamento. */
  private async captions(args: Args): Promise<"job"> {
    const { speech } = this.api(), { clips, label, track } = speechClips(this.context(), args);
    const old = captionsOver(this.api().state, clips);
    if (old && !args.trocar_existentes) throw new AgentError(`Já existem ${old} legenda(s) nesse trecho, talvez revisadas pela pessoa. Para trocar por novas, use trocar_existentes; para corrigir, use editar_legendas.`);
    const listen = (download: boolean) => async (tell: (job: Job) => void): Promise<Job> => {
      let cancelled = false;
      const cancel = () => { cancelled = true; speech.cancel(); };
      const show = (line: string) => { tell({ stage: "running", text: line }); this.show({ task: { text: line, cancel } }); };
      const percent = (share: number) => `${Math.round(Math.min(1, share) * 100)}%`;
      const stopped: Job = { stage: "refused", text: "A pessoa cancelou a transcrição. Nada mudou" };
      try {
        if (download) {
          show("Baixando a IA de transcrição: 0%");
          if (!await speech.download((share) => show(`Baixando a IA de transcrição: ${percent(share)}`)) || cancelled) return stopped;
        }
        show("Preparando a transcrição…");
        const heard = await speech.transcribe(speechRanges(clips), args.idioma && args.idioma !== "auto" ? args.idioma : null, (share) => show(`Transcrevendo a fala (${label}): ${percent(share)}`));
        if (!heard || cancelled) return stopped;
        while (this.api().blockedBy && !cancelled) { show(`Transcrição pronta. Esperando a pessoa fechar a janela "${this.api().blockedBy}"`); await sleep(300); }
        if (cancelled) return stopped;
        // A pessoa pode ter editado enquanto isso: as palavras valem para os clipes como estão agora.
        const ids = new Set(clips.map((clip) => clip.id)), { state } = this.api();
        const now = this.api().screen === "editor" ? state.clips.filter((clip) => heard.words.has(clip.mediaId) && (track ? clip.trackId === track : ids.has(clip.id))).sort((a, b) => a.start - b.start) : [];
        if (heard.words.size && !now.length) return { stage: "error", text: "A fala transcrita não está mais na timeline. Nada mudou" };
        const made = captionSpeech(this.context(), now, heard, args.tamanho);
        await this.change(made.state);
        return { stage: "done", text: made.text };
      } finally { this.show({ task: null }); }
    };
    if (await speech.ready()) return this.launch("Transcrever a fala", listen(false));
    const size = `${Math.round(speech.bytes / 1e6)} MB`;
    return this.ask({ title: `Baixar a IA que transcreve a fala (${size})`, lines: ["O assistente quer criar legendas a partir da fala. Para isso, o editor precisa de um modelo de IA (Whisper, da OpenAI) que não vem no instalador.", "Ele é baixado uma única vez do site Hugging Face e guardado neste computador. O som do seu vídeo não é enviado."], confirm: "Baixar e transcrever" }, listen(true));
  }

  private async undo(): Promise<ToolResult> {
    const last = this.mine[this.mine.length - 1];
    if (!last || this.api().state !== last) throw new AgentError("Não há mudança sua para desfazer (a última edição foi da pessoa, ou já foi desfeita).");
    this.api().undo();
    this.mine.pop();
    this.note("Desfez a última mudança");
    await sleep(0);
    return text("Última mudança sua desfeita.");
  }

  private async frames(times: number[]): Promise<ToolResult> {
    const api = this.api(), end = endOf(api.state), content: Content[] = [];
    if (!end) throw new AgentError("A timeline está vazia.");
    for (const time of times) {
      const at = Math.min(time, Math.max(0, end - 0.05));
      content.push({ type: "text", text: `${formatTimecode(at)} (${Math.round(at * 1000) / 1000} s)${time > end ? ` — o vídeo acaba em ${formatTimecode(end)}` : ""}` }, { type: "image", data: await api.frame(at), mimeType: "image/jpeg" });
    }
    this.note(`Olhou ${times.length === 1 ? "1 quadro" : `${times.length} quadros`} do vídeo`);
    return { content };
  }

  private async reference(tool: string, args: Args): Promise<ToolResult> {
    const path = localPath(args.arquivo), name = path.split(/[\\/]/).pop();
    if (!await this.api().exists(path)) throw new AgentError(`Não encontrei o vídeo de referência "${path}".`);
    const image = (data: string): Content => ({ type: "image", data, mimeType: "image/jpeg" });
    if (tool === "analisar_referencia") {
      const { info, sheets } = await this.api().analyzeReference(path, args.inicio ?? 0);
      this.note(`Analisou a referência ${name}`);
      return { content: [{ type: "text", text: JSON.stringify(info) }, ...sheets.map(image)] };
    }
    const times = args.instantes as number[], images = await this.api().referenceFrames(path, times);
    this.note(`Olhou a referência ${name} de perto`);
    return { content: times.flatMap((time, index): Content[] => [{ type: "text", text: images[index] ? `${time} s da referência` : `${time} s: a referência não tem imagem nesse instante.` }, ...(images[index] ? [image(images[index])] : [])]) };
  }

  // ---- Biblioteca ------------------------------------------------------------------------
  private async bring(paths: string[]): Promise<MediaItem[]> {
    paths.forEach((path) => localPath(path));
    if (this.api().screen === "home") { this.api().startProject(); await sleep(30); }
    await this.api().importPaths(paths);
    await sleep(30);
    const wanted = new Set(paths.map((path) => path.toLowerCase().replace(/\//g, "\\")));
    return this.api().media.filter((item) => item.path && wanted.has(item.path.toLowerCase().replace(/\//g, "\\")));
  }

  private async import(paths: string[]): Promise<ToolResult> {
    const missing = (await Promise.all(paths.map(async (path) => await this.api().exists(localPath(path)) ? [] : [path]))).flat();
    if (missing.length) throw new AgentError(`Não encontrei: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? `… (${missing.length})` : ""}.`);
    const items = await this.bring(paths);
    if (!items.length) throw new AgentError("Nenhum desses arquivos é vídeo, imagem ou áudio que o editor aceite.");
    this.note(`${items.length} arquivo(s) na biblioteca`);
    const ids = new Set(items.map((item) => item.id));
    const { biblioteca } = describeProject({ ...this.api(), state: { tracks: [], clips: [], captions: [] }, media: this.api().media.filter((item) => ids.has(item.id)) }, {});
    return text(`${items.length} arquivo(s) na biblioteca${items.length < paths.length ? ` (${paths.length - items.length} não são mídia)` : ""}.\n${JSON.stringify(biblioteca)}`);
  }

  private async assemble(args: Args): Promise<ToolResult> {
    if (args.formato && this.api().state.clips.length && this.api().screen === "editor" && args.formato !== this.api().ratio) throw new AgentError("A timeline já tem clipes: use mudar_formato, que pede a aprovação da pessoa.");
    let items = this.api().media;
    if (args.pasta) {
      const paths = await this.api().listFolder(localPath(args.pasta));
      if (!paths.length) throw new AgentError("Essa pasta não tem vídeos, imagens nem áudios (as subpastas não contam).");
      items = await this.bring(paths);
    }
    items = items.filter((item) => !item.missing);
    const audios = items.filter((item) => item.kind === "audio");
    let narration: MediaItem | null = null;
    if (args.narracao === undefined) {
      if (audios.length > 1) throw new AgentError(`Há ${audios.length} áudios: ${audios.slice(0, 20).map((item) => item.name).join(", ")}. Diga qual é a narração (ou "nenhuma").`);
      narration = audios[0] ?? null;
    } else if (args.narracao !== "nenhuma") {
      narration = findMedia(this.api().media, args.narracao);
      if (narration.kind !== "audio" || !narration.duration) throw new AgentError(`"${narration.name}" não serve de narração: não é áudio ou não consegui medir a duração.`);
    }
    const visual = items.filter((item) => item.kind === "image" || item.kind === "video").map((item): AssemblyItem => ({ id: item.id, name: item.name, kind: item.kind as "image" | "video", duration: item.duration ?? null }));
    const plan = planAssembly(visual, { narrationDuration: narration?.duration ?? null, lastImageDuration: args.duracao_ultima_imagem ?? this.api().imageDuration });
    if (!plan.clips.length) throw new AgentError("Nenhum arquivo tem o tempo no nome (ex.: 0-05.png). As mídias estão na biblioteca: monte com adicionar_clipes.");
    if (args.formato) this.api().setRatio(args.formato);
    await this.change(applyPlan(this.api().state, plan, narration), `Montagem automática: ${plan.clips.length} arquivo(s)${narration ? ` com a narração ${narration.name}` : ""}`);
    this.api().movePlayhead(0);
    const issues = [...plan.issues.map((issue) => issue.message), ...plan.skipped.map((item) => `${item.name}: ${item.reason}`)];
    return text(`Montagem pronta: ${plan.clips.length} arquivo(s)${narration ? `, com a narração "${narration.name}"` : ", sem narração"}. Duração: ${formatTimecode(endOf(this.api().state))}.${issues.length ? `\nAvisos:\n${issues.slice(0, 50).join("\n")}` : ""}`);
  }

  // ---- Aprovações -------------------------------------------------------------------------
  /** Começa um trabalho que não precisa de aprovação. */
  private launch(title: string, work: (tell: (job: Job) => void) => Promise<Job>): "job" {
    if (this.job?.stage === "running") throw new AgentError("O último pedido ainda está em andamento. Use ver_andamento.");
    const job: Job = { stage: "running", text: `Em andamento: ${title}` };
    this.job = job;
    this.carry(job, work);
    return "job";
  }

  private carry(job: Job, work: (tell: (job: Job) => void) => Promise<Job>) {
    const tell = (next: Job) => { Object.assign(job, next); };
    void work(tell).catch((error): Job => ({ stage: "error", text: error instanceof Error ? error.message : String(error) }))
      .then((end) => { tell(end); this.note(end.text.split("\n")[0], end.stage === "done"); });
  }

  /** Mostra o pedido na tela e, se a pessoa aprovar, executa `work`. O agente acompanha por `follow`. */
  private ask(request: Omit<Approval, "id" | "answer">, work: (tell: (job: Job) => void) => Promise<Job>): "job" {
    if (this.job?.stage === "running") throw new AgentError("O último pedido ainda está em andamento. Use ver_andamento.");
    const job: Job = { stage: "waiting", text: `Esperando a pessoa aprovar na tela: ${request.title}` };
    this.job = job;
    const tell = (next: Job) => { Object.assign(job, next); };
    const answer = (ok: boolean) => {
      if (job.stage !== "waiting") return;
      this.show({ approval: null });
      if (!ok) { tell({ stage: "refused", text: `A pessoa não aprovou: ${request.title}. Não peça de novo sem ela pedir.` }); this.note(`Recusado: ${request.title}`, false); return; }
      tell({ stage: "running", text: `Aprovado, em andamento: ${request.title}` });
      this.carry(job, work);
    };
    this.show({ approval: { ...request, id: this.next++, answer } });
    return "job";
  }

  private async follow(wait: number): Promise<ToolResult> {
    const job = this.job, limit = Date.now() + wait, stage = job?.stage;
    if (!job) return text("Nenhum pedido em andamento nesta sessão.");
    while ((job.stage === "waiting" || (job.stage === "running" && stage === "running")) && Date.now() < limit) await sleep(200);
    // Depois de aprovar, salvar e mudar o formato levam um instante.
    if (stage === "waiting" && job.stage === "running") await sleep(600);
    return { ...text(job.stage === "waiting" ? `${job.text}. Ela ainda não respondeu; o pedido continua na tela. Use ver_andamento.` : job.text), ...(job.stage === "error" ? { isError: true } : {}) };
  }

  private async format(ratio: string): Promise<ToolResult | "job"> {
    const api = this.api();
    if (api.ratio === ratio) return text(`O projeto já está em ${ratio}.`);
    const apply = () => { this.api().setRatio(ratio); return `Formato do vídeo: ${ratio}`; };
    if (!api.state.clips.length) { const said = apply(); this.note(said); await sleep(0); return text(`${said}.`); }
    return this.ask({ title: `Mudar o formato do vídeo de ${api.ratio} para ${ratio}`, lines: ["Os clipes ficam onde estão, mas o enquadramento muda. O Ctrl+Z não desfaz essa troca: para voltar, escolha o formato antigo na prévia."], confirm: "Mudar formato" },
      async () => ({ stage: "done", text: apply() }));
  }

  private async save(args: Args): Promise<ToolResult | "job"> {
    const api = this.api(), path = args.arquivo ? localPath(args.arquivo, ".sveproj") : api.projectPath;
    const replaces = Boolean(path && path !== api.projectPath && await api.exists(path));
    return this.ask({ title: "Salvar o projeto", lines: [path ?? "Você escolhe onde salvar na próxima janela."], ...(replaces ? { warning: "Esse arquivo já existe e será substituído." } : {}), confirm: path ? "Salvar" : "Escolher onde salvar" }, async () => {
      const saved = await this.api().save(path);
      return saved ? { stage: "done", text: `Projeto salvo em ${saved}` } : { stage: "refused", text: "O projeto não foi salvo: a pessoa cancelou ou o arquivo não pôde ser gravado" };
    });
  }

  private async export(args: Args): Promise<ToolResult | "job"> {
    const api = this.api(), path = args.arquivo ? localPath(args.arquivo, ".mp4") : null;
    if (!api.state.clips.length) throw new AgentError("A timeline está vazia.");
    const settings = { ...(args.resolucao ? { resolution: args.resolucao } : {}), ...(args.quadros_por_segundo ? { fps: args.quadros_por_segundo } : {}) };
    const details = [`Duração: ${formatTimecode(endOf(api.state))}`, ...(args.resolucao ? [`${args.resolucao}p`] : []), ...(args.quadros_por_segundo ? [`${args.quadros_por_segundo} quadros por segundo`] : [])].join(" · ");
    return this.ask({ title: "Exportar o vídeo", lines: [path ?? "Você escolhe onde salvar na próxima janela.", details], ...(path && await api.exists(path) ? { warning: "Esse arquivo já existe e será substituído." } : {}), confirm: "Exportar" },
      (tell) => new Promise<Job>((resolve) => {
        const onStatus = (status: ExportStatus) => {
          if (status.stage === "rendering") tell({ stage: "running", text: `Exportando: ${Math.round(status.progress * 100)}%` });
          else if (status.stage === "done") resolve({ stage: "done", text: `Vídeo exportado em ${Math.round(status.seconds)} s: ${status.output}` });
          else if (status.stage === "error") resolve({ stage: "error", text: `A exportação falhou: ${status.message}` });
          else resolve({ stage: "refused", text: "A pessoa cancelou a exportação" });
        };
        this.api().startExport({ output: path, settings, onStatus });
      }));
  }
}
