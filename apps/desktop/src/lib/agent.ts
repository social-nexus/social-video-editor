import type { Caption, ClipColor, KeyChannel, MediaItem, TextStyle, TimelineClip, TimelineState, Track } from "../types";
import catalog from "./agentTools.json";
import { makeAnimation } from "./animations";
import { clampFade, DEFAULT_DUCKING } from "./audio";
import { cleanAmount } from "./blur";
import { retimeCaption } from "./captionTimes";
import { sortCaptions } from "./captions";
import { cleanColor, COLOR_PRESETS, isNeutralColor, NEUTRAL_COLOR } from "./color";
import { DEFAULT_INTENSITY, makeMotion, presetForIndex } from "./effects";
import { clearKeys, CURVES, hasKeys, keysOf, setChannel, stretchKeys, validKeys } from "./keyframes";
import { makeLoop } from "./loops";
import { DEFAULT_MARKER_COLOR, nextMarkerName, sortMarkers } from "./markers";
import { normalizeAngle } from "./placement";
import { placeClips, regroupAfterSplit, removeClips } from "./selection";
import { buildSpeechCaptions, CAPTION_SIZES, placeCaptions, speechSources, unsureWords, wordsOnTimeline } from "./speech";
import type { SpeechWord } from "./speechCore";
import { applyCuts, clipLevels, DEFAULT_SILENCE, findSilences, linkedClips, suggestThreshold, totalOf, type TimeRange } from "./silence";
import { DEFAULT_TEXT_DURATION, makeText, templateClip, TEXT_MEDIA_ID, TEXT_TEMPLATES, textLabel, validTextStyle } from "./text";
import { formatSeconds, formatTimecode, MIN_CLIP_DURATION, roundTime } from "./time";
import { clampClipDuration, clipEnd, clipSpeed, sourceDurationOf, splitClip } from "./timeline";
import { firstTrackFor, newTrack, overlayTrack, trackEnd, trackKindFor, trackLabel } from "./tracks";
import { makeTransition, previousAdjacent } from "./transitions";

/**
 * Ações do Assistente de IA na timeline. Tudo aqui é puro: recebe o projeto e o pedido, devolve o projeto novo e o
 * que dizer ao agente. Quem chama grava a mudança num passo só do desfazer. Os pedidos já chegam conferidos
 * pelos formatos do agentTools.json (`checkArgs`).
 */
export type AgentContext = { state: TimelineState; media: MediaItem[]; playhead: number; imageDuration: number };
export type AgentEdit = { state: TimelineState; text: string };
export type Args = Record<string, any>;

/** Pedido que não dá para atender: a mensagem volta para o agente. */
export class AgentError extends Error {}
const fail = (message: string): never => { throw new AgentError(message); };

// ---- Conferência dos pedidos ----------------------------------------------------------

export type Schema = { type?: string; enum?: unknown[]; minimum?: number; maximum?: number; maxItems?: number; minItems?: number; maxLength?: number;
  items?: Schema; properties?: Record<string, Schema>; required?: string[]; description?: string };

export const toolSchema = (tool: string) => catalog.tools.find((entry) => entry.name === tool)?.inputSchema as unknown as Schema | undefined;

/** Primeiro problema do pedido em relação ao formato da ferramenta (null = tudo certo). */
export function checkArgs(schema: Schema, value: unknown, where = ""): string | null {
  const at = where || "o pedido";
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${at} precisa ser um objeto.`;
    for (const key of schema.required ?? []) if ((value as Args)[key] === undefined) return `Falta "${key}"${where ? ` em ${where}` : ""}.`;
    for (const [key, entry] of Object.entries(value)) {
      const known = schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, key) ? schema.properties[key] : null;
      if (!known) return `"${key}" não existe${where ? ` em ${where}` : ""}. Use: ${Object.keys(schema.properties ?? {}).join(", ") || "nada"}.`;
      const problem = entry === undefined ? null : checkArgs(known, entry, where ? `${where}.${key}` : key);
      if (problem) return problem;
    }
    return null;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return `${at} precisa ser uma lista.`;
    if (value.length < (schema.minItems ?? 0)) return `${at} está vazio.`;
    if (value.length > (schema.maxItems ?? Infinity)) return `${at} tem itens demais (máximo ${schema.maxItems}).`;
    for (let i = 0; i < value.length; i++) { const problem = schema.items && checkArgs(schema.items, value[i], `${at}[${i}]`); if (problem) return problem; }
    return null;
  }
  if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${at} precisa ser um número.`;
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) return `${at} precisa ficar entre ${schema.minimum ?? "−∞"} e ${schema.maximum ?? "∞"}.`;
  } else if (schema.type === "string") {
    if (typeof value !== "string") return `${at} precisa ser um texto.`;
    if (value.length > (schema.maxLength ?? Infinity)) return `${at} é longo demais (máximo ${schema.maxLength} letras).`;
  } else if (schema.type === "boolean" && typeof value !== "boolean") return `${at} precisa ser true ou false.`;
  if (schema.enum && !schema.enum.includes(value)) return `${at} não aceita "${String(value)}". Use: ${schema.enum.join(", ")}.`;
  return null;
}

// ---- Nomes curtos ------------------------------------------------------------------------

/** O começo do id basta para o agente (e gasta bem menos texto que o id inteiro). */
export const shortId = (id: string) => id.slice(0, 8);

function findById<T extends { id: string }>(list: T[], ref: string, what: string): T {
  const found = list.filter((entry) => entry.id === ref || (ref.length >= 4 && entry.id.startsWith(ref)));
  if (found.length === 1) return found[0];
  return fail(`Não achei ${what} "${ref}"${found.length ? " (o começo do id serve para mais de um)" : ""}. Use ver_projeto para ver os ids.`);
}

/** Mídia pelo id, pelo nome do arquivo ou pelo caminho. */
export function findMedia(media: MediaItem[], ref: string): MediaItem {
  const name = ref.toLowerCase();
  const named = media.filter((item) => item.name.toLowerCase() === name || item.path?.toLowerCase().replace(/\//g, "\\") === name.replace(/\//g, "\\"));
  if (named.length === 1) return named[0];
  if (named.length > 1) return fail(`Há ${named.length} mídias chamadas "${ref}". Use o id.`);
  return findById(media, ref, "a mídia");
}

const labelOf = (state: TimelineState, trackId: string) => { const track = state.tracks.find((entry) => entry.id === trackId); return track ? trackLabel(track, state.tracks) : "?"; };

function findTrack(state: TimelineState, ref: string): Track {
  return state.tracks.find((track) => trackLabel(track, state.tracks) === ref.toUpperCase()) ?? findById(state.tracks, ref, "a trilha");
}

const unlocked = (state: TimelineState, track: Track): Track => track.locked ? fail(`A trilha ${trackLabel(track, state.tracks)} está travada pela pessoa. Use outra, ou peça para ela destravar.`) : track;

function findClip(state: TimelineState, ref: string): TimelineClip {
  const clip = findById(state.clips, ref, "o clipe");
  unlocked(state, state.tracks.find((track) => track.id === clip.trackId)!);
  return clip;
}

const mediaOf = (ctx: AgentContext, clip: TimelineClip) => ctx.media.find((item) => item.id === clip.mediaId);
const nameOf = (ctx: AgentContext, clip: TimelineClip) => clip.text ? textLabel(clip.text) : mediaOf(ctx, clip)?.name ?? "(mídia removida)";
const sourceOf = (ctx: AgentContext, clip: TimelineClip) => sourceDurationOf(mediaOf(ctx, clip));

// ---- Ver -----------------------------------------------------------------------------------

const NONE = "nenhum";

/** Um clipe como o agente vê: só o que difere do normal, com os mesmos nomes usados para mudar. */
export function describeClip(clip: TimelineClip, ctx: Pick<AgentContext, "state" | "media">) {
  const item = ctx.media.find((entry) => entry.id === clip.mediaId), p = clip.placement;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    id: shortId(clip.id), trilha: labelOf(ctx.state, clip.trackId), tipo: clip.text ? "texto" : item?.kind === "image" ? "imagem" : item?.kind === "audio" ? "audio" : "video",
    nome: clip.text ? textLabel(clip.text) : item?.name ?? "(mídia removida)",
    inicio: clip.start, duracao: clip.duration, fim: roundTime(clipEnd(clip)),
    ...(clip.inPoint ? { ponto_inicial: clip.inPoint } : {}), ...(clip.speed ? { velocidade: clip.speed } : {}),
    ...(clip.volume !== undefined ? { volume: clip.volume } : {}), ...(clip.fadeIn ? { fade_entrada: clip.fadeIn } : {}), ...(clip.fadeOut ? { fade_saida: clip.fadeOut } : {}),
    ...(p ? { x: round(p.x), y: round(p.y), tamanho: round(p.scale), rotacao: round(p.rotation) } : {}), ...(clip.opacity !== undefined ? { opacidade: clip.opacity } : {}),
    ...(clip.fit ? { encaixe: clip.fit } : {}), ...(clip.motion ? { movimento: clip.motion.preset } : {}),
    ...(clip.animIn ? { animacao_entrada: clip.animIn.type } : {}), ...(clip.animOut ? { animacao_saida: clip.animOut.type } : {}),
    ...(clip.transition ? { transicao: clip.transition.type, duracao_transicao: clip.transition.duration } : {}), ...(clip.loop ? { efeito_continuo: clip.loop.type } : {}),
    ...(clip.color ? { cor_ajustada: true } : {}), ...(clip.lut ? { lut: clip.lut.name } : {}), ...(clip.blur ? { desfoque: clip.blur } : {}), ...(clip.backdrop ? { fundo_desfocado: clip.backdrop } : {}),
    ...(clip.voice ? { melhorar_voz: clip.voice } : {}), ...(clip.crop ? { cortado: true } : {}), ...(clip.chroma ? { chroma_key: true } : {}), ...(clip.matte ? { fundo_removido: true } : {}),
    ...(clip.keys ? { keyframes: Object.keys(clip.keys) } : {}), ...(clip.group ? { grupo: shortId(clip.group) } : {}),
    ...(clip.text && clip.text.content !== textLabel(clip.text) ? { texto: clip.text.content } : {}),
  };
}

export const endOf = (state: TimelineState) => roundTime(Math.max(0, ...state.clips.map(clipEnd)));
const inside = (range: Args, start: number, end: number) => end >= (range.de ?? 0) && start <= (range.ate ?? Infinity);

export function describeProject(ctx: AgentContext, info: Args, range: Args = {}) {
  const { state, media } = ctx;
  return {
    ...info, duracao: endOf(state), playhead: roundTime(ctx.playhead),
    trilhas: state.tracks.map((track) => ({ trilha: trackLabel(track, state.tracks), tipo: track.kind === "video" ? "video" : "audio",
      ...(track.locked ? { travada: true } : {}), ...(track.hidden ? { oculta: true } : {}), ...(track.muted ? { muda: true } : {}), ...(track.solo ? { solo: true } : {}),
      ...(track.volume !== undefined ? { volume: track.volume } : {}), ...(track.ducking ? { voz: true } : {}) })),
    clipes: [...state.clips].filter((clip) => inside(range, clip.start, clipEnd(clip))).sort((a, b) => a.start - b.start).map((clip) => describeClip(clip, ctx)),
    legendas: state.captions.length, marcadores: (state.markers ?? []).map((marker) => ({ id: shortId(marker.id), instante: marker.time, nome: marker.name })),
    biblioteca: media.map((item) => ({ id: shortId(item.id), nome: item.name, tipo: item.kind === "image" ? "imagem" : item.kind, ...(item.duration ? { duracao: item.duration } : {}), ...(item.missing ? { arquivo_sumiu: true } : {}) })),
  };
}

export const describeCaptions = (state: TimelineState, range: Args = {}) =>
  state.captions.filter((caption) => inside(range, caption.start, caption.end)).map((caption) => ({ id: shortId(caption.id), inicio: caption.start, fim: caption.end, texto: caption.text }));

// ---- Ajustes de um clipe ---------------------------------------------------------------------

const STYLE: Record<string, keyof TextStyle> = { fonte: "font", tamanho_letra: "size", peso: "weight", italico: "italic", maiusculas: "uppercase", cor_texto: "color", alinhamento: "align",
  contorno: "outline", cor_contorno: "outlineColor", sombra: "shadow", fundo_texto: "background", cor_fundo: "backgroundColor", opacidade_fundo: "backgroundOpacity" };
const COLOR: Record<string, keyof ClipColor> = { brilho: "brightness", contraste: "contrast", saturacao: "saturation", temperatura: "temperature", sepia: "sepia" };
const SPATIAL: [string, KeyChannel][] = [["x", "position"], ["y", "position"], ["tamanho", "scale"], ["rotacao", "rotation"], ["opacidade", "opacity"], ["volume", "volume"]];

/** Liga, troca ou (com undefined) tira um campo do clipe. */
function put<K extends keyof TimelineClip>(clip: TimelineClip, key: K, value: TimelineClip[K] | undefined | null) {
  if (value === undefined || value === null) delete clip[key]; else clip[key] = value;
}

/** Tudo o que não é tempo nem trilha. `index` = posição na lista do pedido (para alternar movimentos). */
function applyLook(clip: TimelineClip, args: Args, kind: string, index: number): TimelineClip {
  let next = { ...clip };
  const visual = kind !== "audio", name = clip.text ? textLabel(clip.text) : shortId(clip.id);
  const styled = Object.keys(STYLE).filter((key) => args[key] !== undefined);
  if (!clip.text && (args.texto !== undefined || styled.length)) fail(`O clipe ${name} não é de texto: ${args.texto !== undefined ? "texto" : styled[0]} não serve para ele.`);
  for (const [key, channel] of SPATIAL) {
    if (args[key] === undefined) continue;
    if (!visual && channel !== "volume") fail(`O clipe ${name} é só de som: ${key} não serve para ele.`);
    if (keysOf(next, channel).length) fail(`O clipe ${name} tem keyframes em "${channel}". Mude com definir_keyframes (pontos: [] tira os keyframes).`);
  }
  if (args.x !== undefined || args.y !== undefined) next = setChannel(next, "position", 0, [args.x ?? next.placement?.x ?? 0, args.y ?? next.placement?.y ?? 0]);
  if (args.tamanho !== undefined) next = setChannel(next, "scale", 0, [args.tamanho]);
  if (args.rotacao !== undefined) next = setChannel(next, "rotation", 0, [normalizeAngle(args.rotacao)]);
  if (args.opacidade !== undefined) next = setChannel(next, "opacity", 0, [args.opacidade]);
  if (args.volume !== undefined) next = setChannel(next, "volume", 0, [args.volume]);
  if (args.encaixe !== undefined) put(next, "fit", args.encaixe === "contain" ? undefined : args.encaixe);
  if (args.movimento !== undefined || args.intensidade_movimento !== undefined) {
    const preset = args.movimento === "alternado" ? presetForIndex("alternate", index) : args.movimento ?? next.motion?.preset;
    if (!preset || preset === "custom") fail("Para mudar a intensidade, diga também o movimento.");
    put(next, "motion", preset === NONE ? undefined : makeMotion(preset, args.intensidade_movimento ?? DEFAULT_INTENSITY));
  }
  for (const [key, field] of [["animacao_entrada", "animIn"], ["animacao_saida", "animOut"]] as const)
    if (args[key] !== undefined) put(next, field, args[key] === NONE ? undefined : makeAnimation(args[key], args.duracao_animacao));
  if (args.efeito_continuo !== undefined) put(next, "loop", args.efeito_continuo === NONE ? undefined : makeLoop(args.efeito_continuo));
  if (args.transicao !== undefined) put(next, "transition", args.transicao === NONE ? undefined : makeTransition(args.transicao, args.duracao_transicao));
  else if (args.duracao_transicao !== undefined && next.transition) next.transition = makeTransition(next.transition.type, args.duracao_transicao);
  const tint = Object.keys(COLOR).filter((key) => args[key] !== undefined);
  if (args.cor !== undefined || tint.length) {
    const base = args.cor === undefined ? next.color ?? NEUTRAL_COLOR : COLOR_PRESETS.find((preset) => preset.id === args.cor)?.color ?? NEUTRAL_COLOR;
    const color = cleanColor({ ...base, ...Object.fromEntries(tint.map((key) => [COLOR[key], args[key]])) });
    put(next, "color", isNeutralColor(color) ? undefined : color);
  }
  if (args.desfoque !== undefined) put(next, "blur", cleanAmount(args.desfoque) || undefined);
  if (args.fundo_desfocado !== undefined) put(next, "backdrop", cleanAmount(args.fundo_desfocado) || undefined);
  if (args.melhorar_voz !== undefined) put(next, "voice", args.melhorar_voz === NONE ? undefined : args.melhorar_voz);
  if (next.text && (args.texto !== undefined || styled.length)) {
    const style = validTextStyle({ ...next.text.style, ...Object.fromEntries(styled.map((key) => [STYLE[key], args[key]])) });
    next.text = { ...next.text, content: args.texto ?? next.text.content, style };
  }
  for (const [key, field] of [["fade_entrada", "fadeIn"], ["fade_saida", "fadeOut"]] as const)
    if (args[key] !== undefined) put(next, field, clampFade(next, field, args[key]) || undefined);
  return next;
}

/** Tempos novos do clipe; avisa quando a mídia não chega até onde foi pedido. */
function applyTimes(clip: TimelineClip, args: Args, source: number | null, notes: string[]): TimelineClip {
  let next = { ...clip };
  if (args.velocidade !== undefined) {
    if (clip.text) fail("Texto não tem velocidade: mude a duração.");
    next = stretchKeys(next, clipSpeed(clip) / args.velocidade);
    next.duration = clip.duration * clipSpeed(clip) / args.velocidade;
    put(next, "speed", args.velocidade === 1 ? undefined : args.velocidade);
  }
  if (args.ponto_inicial !== undefined) {
    if (source === null) fail(`O clipe ${shortId(clip.id)} não vem de vídeo nem de áudio: ponto_inicial não serve para ele.`);
    else if (args.ponto_inicial > source - MIN_CLIP_DURATION) fail(`ponto_inicial passa do fim da mídia (${formatSeconds(source)} s).`);
    next.inPoint = roundTime(args.ponto_inicial);
  }
  const wanted = args.duracao ?? next.duration;
  next.duration = clampClipDuration(next, source, wanted);
  if (args.duracao !== undefined && next.duration < wanted - 0.001) notes.push(`${shortId(clip.id)} ficou com ${formatSeconds(next.duration)} s: a mídia acaba ali`);
  if (args.inicio !== undefined) next.start = roundTime(args.inicio);
  return next;
}

const TIMES = ["inicio", "duracao", "ponto_inicial", "velocidade", "trilha"];
const overwritten = (count: number) => count ? ` ${count} clipe(s) que estavam embaixo foram cortados ou substituídos.` : "";
const tail = (notes: string[]) => notes.length ? ` Atenção: ${notes.join("; ")}.` : "";
const listed = (state: TimelineState, media: MediaItem[], ids: string[]) =>
  JSON.stringify(state.clips.filter((clip) => ids.includes(clip.id)).map((clip) => { const { id, trilha, nome, inicio, duracao } = describeClip(clip, { state, media }); return { id, trilha, nome, inicio, duracao }; }));

// ---- Ações ------------------------------------------------------------------------------------------

/** Trilha para um clipe novo ou movido; "nova" cria uma só por pedido para cada tipo. */
function targetTrack(state: TimelineState, ref: string | undefined, kind: "video" | "audio", span: [number, number] | null, created: Map<string, string>): { state: TimelineState; id: string } {
  const create = () => {
    const known = created.get(kind);
    if (known) return { state, id: known };
    const track = newTrack(kind);
    created.set(kind, track.id);
    return { state: { ...state, tracks: [...state.tracks, track] }, id: track.id };
  };
  if (ref === "nova") return create();
  if (ref === "por cima") {
    if (kind !== "video" || !span) return fail('"por cima" só serve para imagem, vídeo e texto, com o inicio informado.');
    const above = overlayTrack(state.tracks, state.clips, span[0], span[1]);
    if (above) return { state, id: above };
    created.delete(kind);
    return create();
  }
  if (!ref) { const first = firstTrackFor(state.tracks, kind); return first ? { state, id: first.id } : create(); }
  const track = unlocked(state, findTrack(state, ref));
  if (track.kind !== kind) fail(`A trilha ${trackLabel(track, state.tracks)} é de ${track.kind === "video" ? "vídeo" : "áudio"}: não recebe esse clipe.`);
  return { state, id: track.id };
}

function addClips(ctx: AgentContext, args: Args): AgentEdit {
  let state = ctx.state, touched = 0;
  const notes: string[] = [], ids: string[] = [], created = new Map<string, string>();
  (args.clipes as Args[]).forEach((entry, index) => {
    const item = findMedia(ctx.media, entry.midia);
    if (item.missing) fail(`O arquivo de "${item.name}" não está mais no lugar. Peça para a pessoa relinkar.`);
    const kind = trackKindFor(item.kind), source = sourceDurationOf(item);
    if (item.kind !== "image" && source === null && entry.duracao === undefined) fail(`Não consegui medir a duração de "${item.name}". Informe duracao.`);
    const speed = entry.velocidade ?? 1, from = entry.ponto_inicial ?? 0;
    const length = entry.duracao ?? (source === null ? ctx.imageDuration : Math.max(MIN_CLIP_DURATION, (source - from) / speed));
    const target = targetTrack(state, entry.trilha, kind, entry.inicio === undefined ? null : [entry.inicio, entry.inicio + length], created);
    state = target.state;
    const base: TimelineClip = { id: crypto.randomUUID(), mediaId: item.id, trackId: target.id, start: roundTime(trackEnd(state.clips, target.id)), duration: length * speed, inPoint: 0 };
    const clip = applyLook(applyTimes(base, { ...entry, duracao: length }, source, notes), entry, item.kind, index);
    const placed = placeClips(state.clips, [clip], (other) => sourceOf(ctx, other) !== null);
    touched += placed.touched;
    state = { ...state, clips: placed.clips };
    ids.push(clip.id);
  });
  return { state, text: `${ids.length} clipe(s) na timeline.${overwritten(touched)}${tail(notes)}\n${listed(state, ctx.media, ids)}` };
}

function changeClips(ctx: AgentContext, args: Args): AgentEdit {
  let state = ctx.state;
  const notes: string[] = [], moved: TimelineClip[] = [], ids = new Set<string>(), created = new Map<string, string>(), joined: string[] = [];
  (args.clipes as Args[]).forEach((entry, index) => {
    const clip = findClip(state, entry.id);
    if (ids.has(clip.id)) fail(`O clipe ${entry.id} aparece duas vezes no pedido.`);
    ids.add(clip.id);
    const kind = clip.text ? "text" : mediaOf(ctx, clip)?.kind ?? "video";
    let next = applyTimes(clip, entry, sourceOf(ctx, clip), notes);
    if (entry.trilha !== undefined) {
      const target = targetTrack({ ...state, clips: state.clips.filter((other) => other.id !== clip.id) }, entry.trilha, kind === "audio" ? "audio" : "video", [next.start, clipEnd(next)], created);
      state = { ...state, tracks: target.state.tracks };
      next.trackId = target.id;
    }
    next = applyLook(next, entry, kind, index);
    if (TIMES.some((key) => entry[key] !== undefined)) moved.push(next);
    state = { ...state, clips: state.clips.map((other) => other.id === clip.id ? next : other) };
    if (next.transition && entry.transicao !== undefined) joined.push(clip.id);
  });
  const clash = moved.find((a) => moved.some((b) => a !== b && a.trackId === b.trackId && a.start < clipEnd(b) - 1e-6 && b.start < clipEnd(a) - 1e-6));
  if (clash) fail(`O clipe ${shortId(clash.id)} ficaria em cima de outro do mesmo pedido, na mesma trilha. Ajuste inicio, duracao ou trilha.`);
  const placed = moved.length ? placeClips(state.clips, moved, (other) => sourceOf(ctx, other) !== null) : { clips: state.clips, touched: 0 };
  state = { ...state, clips: placed.clips };
  // A transição só existe entre clipes colados: avisa em vez de deixar o agente achar que funcionou.
  const loose = state.clips.filter((clip) => joined.includes(clip.id) && !previousAdjacent(clip, state.clips)).map((clip) => shortId(clip.id));
  if (loose.length) notes.push(`a transição de ${loose.join(", ")} só aparece com outro clipe colado antes, na mesma trilha`);
  return { state, text: `${ids.size} clipe(s) alterado(s).${overwritten(placed.touched)}${tail(notes)}\n${listed(state, ctx.media, [...ids])}` };
}

function deleteClips(ctx: AgentContext, args: Args): AgentEdit {
  const ids = new Set((args.ids as string[]).map((ref) => findClip(ctx.state, ref).id));
  return { state: { ...ctx.state, clips: removeClips(ctx.state.clips, ids, Boolean(args.fechar_espacos)) },
    text: `${ids.size} clipe(s) removido(s)${args.fechar_espacos ? ", e os seguintes das mesmas trilhas voltaram para fechar o espaço" : ""}. Os arquivos continuam na biblioteca.` };
}

function splitClips(ctx: AgentContext, args: Args): AgentEdit {
  const { state } = ctx, at = roundTime(args.instante);
  const open = new Set(state.tracks.filter((track) => !track.locked).map((track) => track.id));
  const chosen = args.ids ? (args.ids as string[]).map((ref) => findClip(state, ref)) : state.clips.filter((clip) => open.has(clip.trackId) && clip.start < at && clipEnd(clip) > at);
  const parts = new Map(chosen.map((clip) => [clip.id, splitClip(clip, at, crypto.randomUUID(), sourceOf(ctx, clip) !== null)]));
  const missed = [...parts].filter(([, part]) => !part).map(([id]) => shortId(id)), added = [...parts.values()].flatMap((part) => part ? [part[1].id] : []);
  if (!added.length) fail(`Nenhum clipe para dividir em ${formatTimecode(at)} (o corte precisa cair dentro do clipe, a ${MIN_CLIP_DURATION} s ou mais das pontas).`);
  const clips = regroupAfterSplit(state.clips.flatMap((clip) => parts.get(clip.id) ?? [clip]), new Set(added), at);
  return { state: { ...state, clips }, text: `${added.length} clipe(s) dividido(s) em ${formatTimecode(at)}.${missed.length ? ` Sem corte: ${missed.join(", ")}.` : ""} Segundas partes:\n${listed({ ...state, clips }, ctx.media, added)}` };
}

/** Clipes de onde a fala é lida (o host carrega o som deles antes de cortar). */
export const silenceSources = (ctx: AgentContext, args: Args): MediaItem[] => [...new Set((args.clipes as string[]).map((ref) => {
  const clip = findClip(ctx.state, ref), item = mediaOf(ctx, clip);
  if (!item || clip.text || sourceOf(ctx, clip) === null) return fail(`"${shortId(clip.id)}" não tem som para analisar: use um clipe de vídeo ou de áudio.`);
  return item.missing ? fail(`O arquivo de "${item.name}" não foi encontrado no computador.`) : item;
}))];

/** Corta as pausas de um ou mais clipes num passo só. `levels` = volume de cada mídia, por id. Devolve também os trechos tirados. */
export function cutSilences(ctx: AgentContext, args: Args, levels: Map<string, Float32Array>): AgentEdit & { cuts: TimeRange[] } {
  const { state } = ctx, sources: TimelineClip[] = [];
  for (const ref of args.clipes as string[]) {
    const clip = findClip(state, ref);
    // Ligado a um que já está na lista (vídeo e o som dele): é cortado junto, uma vez só.
    if (!sources.some((other) => linkedClips(other, state.clips).some((entry) => entry.id === clip.id))) sources.push(clip);
  }
  sources.sort((a, b) => a.start - b.start);
  sources.forEach((clip, index) => {
    if (index && clip.start < clipEnd(sources[index - 1]) - 1e-3) fail("Dois desses clipes tocam ao mesmo tempo: cortar a pausa de um cortaria a fala do outro. Corte um por vez.");
  });
  const minSilence = args.pausa_minima ?? DEFAULT_SILENCE.minSilence, padding = args.respiro ?? DEFAULT_SILENCE.padding;
  const keep = (args.manter ?? []) as number[], used = new Set<number>();
  const found = sources.map((clip) => {
    const own = clipLevels(levels.get(clip.mediaId) ?? new Float32Array(), clip), name = nameOf(ctx, clip);
    if (!own.length || own.every((value) => value <= -89)) fail(`"${name}" (${shortId(clip.id)}) não tem som neste trecho.`);
    const threshold = args.limite_volume ?? suggestThreshold(own);
    const ranges = findSilences(own, clip.duration, clipSpeed(clip), { threshold, minSilence, padding })
      .map((range) => ({ start: roundTime(range.start + clip.start), end: roundTime(range.end + clip.start) }));
    const cuts = ranges.filter((range) => !keep.some((time) => time >= range.start - 0.05 && time <= range.end + 0.05 && used.add(time)));
    if (totalOf(cuts) > clip.duration - 0.1) fail(`Com o limite de ${threshold} dB, "${name}" inteiro conta como silêncio. Use um limite_volume mais baixo.`);
    return { clip, name, threshold, cuts };
  });
  const lost = keep.filter((time) => !used.has(time));
  if (lost.length) fail(`Não há pausa em ${lost.join(", ")} s com estes ajustes. Veja as pausas com so_ver.`);
  const cuts = found.flatMap((entry) => entry.cuts), removed = totalOf(cuts);
  const summary = found.map(({ clip, name, threshold, cuts: own }) => `"${name}" (${shortId(clip.id)}): ${own.length} pausa(s), ${formatSeconds(Math.round(totalOf(own) * 10) / 10)} s de ${formatSeconds(Math.round(clip.duration * 10) / 10)} s, limite ${threshold} dB`).join("\n");
  const none = `Nenhuma pausa para cortar com estes ajustes. Para achar pausas menores, diminua pausa_minima (agora ${minSilence} s) e respiro (agora ${padding} s).\n${summary}`;
  if (!cuts.length) return { state, cuts, text: none };
  if (args.so_ver) {
    const shown = cuts.slice(0, 200).map((range) => `${range.start}–${range.end}`).join(", ");
    return { state, cuts, text: `Nada foi cortado ainda. Sairiam:\n${summary}\nTrechos (segundos da timeline): ${shown}${cuts.length > 200 ? "…" : ""}` };
  }
  const locked = new Set(state.tracks.filter((track) => track.locked).map((track) => track.id));
  const warnings = new Set<string>();
  // Do fim para o começo: os cortes de um clipe não mudam os tempos dos que vêm antes.
  const next = [...found].reverse().reduce((current, entry) => {
    if (!entry.cuts.length) return current;
    const linked = linkedClips(entry.clip, state.clips);
    if (linked.some((clip) => locked.has(clip.trackId))) warnings.add("Há um clipe ligado à fala numa trilha travada: ele não foi cortado e perdeu a sincronia.");
    const tracks = new Set((args.todas_as_trilhas ? state.tracks.map((track) => track.id) : linked.map((clip) => clip.trackId)).filter((id) => !locked.has(id)));
    const after = state.clips.filter((clip) => !tracks.has(clip.trackId) && clipEnd(clip) > entry.cuts[0].start);
    if (after.length) warnings.add(`Estes clipes de outras trilhas não se moveram; confira se ainda batem com a fala: ${[...new Set(after.map((clip) => `${nameOf(ctx, clip)} (${shortId(clip.id)})`))].slice(0, 20).join(", ")}.`);
    return applyCuts(current, entry.cuts, tracks, { hasSource: (clip) => sourceOf(ctx, clip) !== null, follow: args.legendas_acompanham ?? true });
  }, state);
  return { state: next, cuts, text: `Silêncio cortado: ${cuts.length} pausa(s), ${formatSeconds(Math.round(removed * 10) / 10)} s a menos.\n${summary}${warnings.size ? `\nAtenção: ${[...warnings].join(" ")}` : ""}\nOs clipes foram divididos: veja os ids novos com ver_projeto.` };
}

/** Clipes com a fala a transcrever: os pedidos, os da trilha pedida, ou os da única trilha com som (ou da trilha de voz). */
export function speechClips(ctx: AgentContext, args: Args): { clips: TimelineClip[]; label: string; track?: string } {
  const { state, media } = ctx, label = (track: Track) => trackLabel(track, state.tracks);
  if (args.clipes) {
    const clips = [...new Set((args.clipes as string[]).map((ref) => findById(state.clips, ref, "o clipe")))].sort((a, b) => a.start - b.start);
    for (const clip of clips) {
      if (clip.text || sourceOf(ctx, clip) === null) fail(`"${shortId(clip.id)}" não tem som para transcrever: use um clipe de vídeo ou de áudio.`);
      if (mediaOf(ctx, clip)?.missing) fail(`O arquivo de "${nameOf(ctx, clip)}" não foi encontrado no computador.`);
    }
    return { clips, label: clips.length === 1 ? nameOf(ctx, clips[0]) : `${clips.length} clipes` };
  }
  const sources = speechSources(state, media, null, label), wanted = args.trilha ? findTrack(state, args.trilha) : null;
  if (wanted) {
    const source = sources.find((entry) => entry.id === wanted.id) ?? fail(`A trilha ${label(wanted)} não tem clipe com som para transcrever.`);
    return { clips: source.clips, label: `trilha ${label(wanted)}`, track: wanted.id };
  }
  if (!sources.length) return fail("Nenhum clipe da timeline tem som para transcrever.");
  const voice = sources.find((entry) => state.tracks.some((track) => track.id === entry.id && track.ducking));
  if (sources.length > 1 && !voice) return fail(`Há som em mais de uma trilha (${sources.map((entry) => entry.label).join("; ")}). Diga em qual está a fala, em trilha ou clipes.`);
  const chosen = voice ?? sources[0];
  return { clips: chosen.clips, label: chosen.label.split(" · ")[0].toLowerCase().replace(/[va]\d+$/, (name) => name.toUpperCase()), track: chosen.id };
}

/** Legendas do projeto que estão nesses clipes (e seriam trocadas). */
export const captionsOver = (state: TimelineState, clips: TimelineClip[]) => state.captions.length - placeCaptions(state.captions, [], clips).length;

const SIZES: Record<string, string> = { curtas: "short", medias: "medium", longas: "long" };
/** Palavras ouvidas (por mídia, no tempo do arquivo) → legendas nesses clipes, num passo só. */
export function captionSpeech(ctx: AgentContext, clips: TimelineClip[], heard: { words: Map<string, SpeechWord[]>; language: string }, size = "medias"): AgentEdit {
  const words = wordsOnTimeline(clips, heard.words);
  if (!words.length) return { state: ctx.state, text: "Nenhuma fala foi encontrada neste som. Nada mudou." };
  const fresh = buildSpeechCaptions(words, CAPTION_SIZES.find((entry) => entry.id === SIZES[size])!.letters), old = captionsOver(ctx.state, clips);
  const unsure = unsureWords(fresh, words), doubts = fresh.filter((caption) => unsure.get(caption.id)!.length);
  const list = doubts.slice(0, 60).map((caption) => `${shortId(caption.id)} (${caption.start} s) "${caption.text}": ${unsure.get(caption.id)!.join(", ")}`).join("\n");
  return { state: { ...ctx.state, captions: placeCaptions(ctx.state.captions, fresh, clips) },
    text: `${fresh.length} legenda(s) criada(s) a partir da fala${old ? `, no lugar de ${old} que já existia(m)` : ""}.${heard.language ? ` Idioma: ${heard.language}.` : ""}${doubts.length ? `\nPalavras que a IA não ouviu bem, em ${doubts.length} legenda(s):\n${list}${doubts.length > 60 ? "\n…" : ""}` : ""}\nConfira o texto com ver_legendas: nomes próprios e termos raros costumam sair errados.` };
}

function addTexts(ctx: AgentContext, args: Args): AgentEdit {
  let state = ctx.state;
  const ids: string[] = [];
  (args.textos as Args[]).forEach((entry, index) => {
    const template = TEXT_TEMPLATES.find((item) => item.id === entry.modelo);
    const start = roundTime(entry.inicio ?? ctx.playhead), duration = roundTime(Math.max(MIN_CLIP_DURATION, entry.duracao ?? DEFAULT_TEXT_DURATION));
    const target = targetTrack(state, entry.trilha ?? "por cima", "video", [start, start + duration], new Map());
    const base: TimelineClip = { id: crypto.randomUUID(), mediaId: TEXT_MEDIA_ID, trackId: target.id, start, duration, inPoint: 0, ...(template ? templateClip(template) : { text: makeText() }) };
    const clip = applyLook(base, entry, "text", index);
    state = { ...target.state, clips: placeClips(target.state.clips, [clip], (other) => sourceOf(ctx, other) !== null).clips };
    ids.push(clip.id);
  });
  return { state, text: `${ids.length} texto(s) na timeline.\n${listed(state, ctx.media, ids)}` };
}

function setKeyframes(ctx: AgentContext, args: Args): AgentEdit {
  const clip = findClip(ctx.state, args.clipe), channel = args.ajuste as KeyChannel, points = args.pontos as Args[];
  const replace = (next: TimelineClip) => ({ ...ctx.state, clips: ctx.state.clips.map((entry) => entry.id === clip.id ? next : entry) });
  if (!points.length) return { state: replace(clearKeys(clip, [channel], 0)), text: `Keyframes de ${channel} removidos de ${shortId(clip.id)}; ficou o valor do começo.` };
  if (channel !== "volume" && mediaOf(ctx, clip)?.kind === "audio") fail("Clipe de som só tem keyframes de volume.");
  if (channel === "volume" && (clip.text || mediaOf(ctx, clip)?.kind === "image")) fail("Esse clipe não tem som.");
  const keys = points.map((point) => {
    if (point.t > clip.duration + 1e-6) fail(`O keyframe em ${point.t} s passa do fim do clipe (${formatSeconds(clip.duration)} s). O tempo conta do começo do clipe.`);
    if (channel === "position" ? point.x === undefined || point.y === undefined : point.valor === undefined) fail(channel === "position" ? "Cada ponto de position precisa de x e y." : `Cada ponto de ${channel} precisa de valor.`);
    return { t: point.t, v: channel === "position" ? [point.x, point.y] : [point.valor], c: CURVES.find((entry) => entry.id === (point.curva ?? "smooth"))!.curve };
  });
  const next: TimelineClip = { ...clip, keys: { ...clip.keys, [channel]: validKeys({ [channel]: keys })![channel] } };
  // O volume fixo multiplica por fora: com keyframes, quem manda são eles (menos no clipe mudo).
  if (channel === "volume" && !hasKeys(clip, ["volume"]) && clip.volume !== 0) delete next.volume;
  return { state: replace(next), text: `${next.keys![channel]!.length} keyframe(s) de ${channel} em ${shortId(clip.id)}.` };
}

function editCaptions(ctx: AgentContext, args: Args): AgentEdit {
  const gone = new Set((args.remover as string[] ?? []).map((ref) => findById(ctx.state.captions, ref, "a legenda").id));
  let captions: Caption[] = args.apagar_todas ? [] : ctx.state.captions.filter((caption) => !gone.has(caption.id));
  for (const entry of (args.alterar ?? []) as Args[]) {
    const old = findById(captions, entry.id, "a legenda");
    const next = { ...old, start: roundTime(entry.inicio ?? old.start), end: roundTime(entry.fim ?? old.end), text: entry.texto ?? old.text };
    captions = captions.map((caption) => caption.id === old.id ? retimeCaption(old, next) : caption);
  }
  const added = ((args.adicionar ?? []) as Args[]).map((entry): Caption => ({ id: crypto.randomUUID(), start: roundTime(entry.inicio), end: roundTime(entry.fim), text: entry.texto.trim() }));
  captions = sortCaptions([...captions, ...added]);
  let trimmed = 0;
  captions = captions.map((caption, i) => {
    if (!caption.text.trim()) fail("Legenda sem texto: para apagar, use remover.");
    const following = captions[i + 1];
    if (!following || caption.end <= following.start + 1e-6) return caption;
    trimmed++;
    return { ...caption, end: following.start };
  });
  const bad = captions.find((caption) => caption.end - caption.start < MIN_CLIP_DURATION - 1e-6);
  if (bad) fail(`A legenda "${bad.text.slice(0, 40)}" (${formatTimecode(bad.start)}) ficaria sem duração: duas legendas não podem aparecer juntas, e o fim vem depois do início.`);
  const count = (number: number, word: string) => number ? [`${number} ${word}`] : [];
  const done = [...(args.apagar_todas && ctx.state.captions.length ? [`${ctx.state.captions.length} apagada(s)`] : []), ...count(gone.size, "removida(s)"), ...count(args.alterar?.length ?? 0, "alterada(s)"), ...count(added.length, "adicionada(s)")];
  if (!done.length) fail("Diga o que fazer: adicionar, alterar, remover ou apagar_todas.");
  return { state: { ...ctx.state, captions }, text: `Legendas: ${done.join(", ")}.${trimmed ? ` ${trimmed} foram encurtadas para não cobrir a seguinte.` : ""} Agora são ${captions.length}.` };
}

function changeTracks(ctx: AgentContext, args: Args): AgentEdit {
  let state = ctx.state;
  for (const entry of args.trilhas as Args[]) {
    const track = findTrack(state, entry.trilha), next = { ...track };
    if (entry.oculta !== undefined) { if (track.kind === "audio") fail("Trilha de áudio não tem imagem: use muda."); next.hidden = entry.oculta; }
    if (entry.muda !== undefined) next.muted = entry.muda;
    if (entry.solo !== undefined) { if (entry.solo) next.solo = true; else delete next.solo; }
    if (entry.volume !== undefined) { if (entry.volume === 1) delete next.volume; else next.volume = entry.volume; }
    if (entry.voz !== undefined) { if (entry.voz) next.ducking = track.ducking ?? DEFAULT_DUCKING; else delete next.ducking; }
    state = { ...state, tracks: state.tracks.map((other) => other.id === track.id ? next : other) };
  }
  return { state, text: `Trilhas alteradas: ${(args.trilhas as Args[]).map((entry) => entry.trilha).join(", ")}.` };
}

function editMarkers(ctx: AgentContext, args: Args): AgentEdit {
  const gone = new Set((args.remover as string[] ?? []).map((ref) => findById(ctx.state.markers ?? [], ref, "o marcador").id));
  let markers = (ctx.state.markers ?? []).filter((marker) => !gone.has(marker.id));
  for (const entry of (args.adicionar ?? []) as Args[]) markers = sortMarkers([...markers, { id: crypto.randomUUID(), time: roundTime(entry.instante), name: entry.nome?.trim() || nextMarkerName(markers), color: DEFAULT_MARKER_COLOR }]);
  if (!gone.size && !args.adicionar?.length) fail("Diga o que fazer: adicionar ou remover.");
  return { state: { ...ctx.state, markers }, text: `Agora são ${markers.length} marcador(es).` };
}

/** Ferramentas que mudam a timeline: uma chamada = um passo do desfazer. */
export const EDIT_TOOLS: Record<string, (ctx: AgentContext, args: Args) => AgentEdit> = {
  adicionar_clipes: addClips, alterar_clipes: changeClips, remover_clipes: deleteClips, dividir_clipes: splitClips, adicionar_textos: addTexts,
  definir_keyframes: setKeyframes, editar_legendas: editCaptions, alterar_trilhas: changeTracks, editar_marcadores: editMarkers,
};
