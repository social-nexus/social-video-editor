import type { CaptionStyle, MediaItem, TimelineClip, TimelineState } from "../types";
import { clipEnd, clipSpeed } from "./timeline";
import { activeDucking, clipVolume, duckGainExpr, effectiveFades, trackAudible, trackVolume, voiceRanges } from "./audio";
import { clipTransformExpr, fadeBlend, keyedPlacementFilters, motionFilters, opacityFilters } from "./renderMotion";
import { hasKeys, keysExpr, keysOf, PLACEMENT_CHANNELS, scaleSizes } from "./keyframes";
import { effectiveAnimations } from "./animations";
import { effectiveTransition, extensionAfter, outgoingTransition, pixelateFilters, pixelBlockExprs, transitionBlendExprs } from "./transitions";
import { buildAssCaptions, type CaptionFontInfo } from "./assCaptions";
import { isIdentity, placementFilters } from "./placement";
import { colorFilters, isNeutralColor } from "./color";
import { loopFades } from "./loops";
import { chromaFilters } from "./chroma";
import { cropFilter, isFullCrop } from "./crop";
import { lutFilters } from "./lut";
import { edgeFilter, type MatteInfo } from "./matteCore";
import { blendFilters } from "./blend";
import { cpuArgs, gpuArgs, type EncoderId } from "./encoders";
import { voiceKey } from "./voice";
import { joinRuns, sumExpr } from "./runs";
import { backdropFilters, blurFilters, blurSigma } from "./blur";

/** Qualidade da exportação (CRF do x264: menor = melhor e maior). */
export const QUALITY_PRESETS = [
  { id: "high", label: "Alta", crf: 18 },
  { id: "good", label: "Boa", crf: 21 },
  { id: "light", label: "Arquivo leve", crf: 26 },
] as const;

/** Velocidade do x264: mais rápido = arquivo um pouco maior com a mesma qualidade. */
export const SPEED_PRESETS = [
  { id: "veryfast", label: "Rápida" },
  { id: "medium", label: "Normal" },
  { id: "slow", label: "Caprichada (lenta)" },
] as const;

export const RESOLUTIONS = [
  { id: 720, label: "720p" },
  { id: 1080, label: "1080p" },
  { id: 1440, label: "1440p" },
  { id: 2160, label: "4K" },
] as const;

export const FRAME_RATES = [24, 25, 30, 60] as const;

export type RenderSettings = {
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  /** Normaliza o volume final para o padrão das redes (−14 LUFS). */
  normalize?: boolean;
  /** Placa de vídeo que codifica. Ausente = processador. */
  encoder?: EncoderId | null;
};

export type ProbeInfo = { hasVideo: boolean; hasAudio: boolean };

/**
 * Texto já desenhado em PNG (do tamanho do quadro) para a exportação.
 * `rate`: sequência de quadros da máquina de escrever (caminho com %04d), em quadros por segundo.
 * `scale`: aumento já desenhado nas letras (o resto do aumento fica para a posição).
 */
export type TextRender = { path: string; rate?: number; scale: number };

export type RenderPlan = {
  inputs: string[];
  filter: string;
  outputArgs: string[];
  /** Os mesmos argumentos com o processador, para quando a placa de vídeo falhar (null = já é o processador). */
  fallbackArgs: string[] | null;
  /** Arquivos de mídia usados (o arquivo final nunca pode ser um deles). */
  sources: string[];
  duration: number;
  warnings: string[];
  /** Legendas em ASS; o Rust grava o arquivo e troca {{ASS_FILE}} / {{FONTS_DIR}} no filtro. */
  ass: string | null;
};

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** Tamanho do vídeo: o lado menor recebe a resolução escolhida (1080p em 9:16 = 1080×1920). */
export function outputSize(ratio: string, shortSide: number): { width: number; height: number } {
  const [w, h] = ratio.split(":").map(Number);
  if (!(w > 0 && h > 0)) return { width: even(shortSide * 16 / 9), height: even(shortSide) };
  return w >= h
    ? { width: even(shortSide * w / h), height: even(shortSide) }
    : { width: even(shortSide), height: even(shortSide * h / w) };
}

const isGif = (path: string) => /\.gif$/i.test(path);

/** Número curto e estável para o ffmpeg (sem notação científica). */
export const num = (value: number) => {
  const fixed = (Math.round(value * 1000) / 1000).toFixed(3);
  return fixed.replace(/\.?0+$/, "") || "0";
};

/** Cadeia de atempo para qualquer velocidade (cada atempo aceita 0,5–100). */
export function tempoChain(speed: number): string[] {
  if (Math.abs(speed - 1) < 1e-6) return [];
  const parts: string[] = [];
  let rest = speed;
  while (rest < 0.5) { parts.push("atempo=0.5"); rest /= 0.5; }
  while (rest > 100) { parts.push("atempo=100"); rest /= 100; }
  parts.push(`atempo=${num(rest)}`);
  return parts;
}

/**
 * Enquadramento: "Encaixar" (sobra transparente, mostra as trilhas de baixo) ou "Preencher" cortando as sobras.
 * Sempre com canal de transparência (PNG transparente continua transparente).
 */
function fitFilter(clip: TimelineClip, width: number, height: number) {
  // Desfoque só na mídia, antes das sobras: a borda dela continua firme (igual ao preview).
  const blur = clip.blur ? `${blurFilters(blurSigma(clip.blur, width, height)).join(",")},` : "";
  const pad = `${blur}format=yuva420p,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0`;
  // Esticar (deforma): até as bordas nas duas direções, ou só numa (a outra fica como no encaixar).
  if (clip.fit === "stretch") return `scale=${width}:${height}:flags=bicubic,${blur}format=yuva420p`;
  if (clip.fit === "stretch-x") return `scale=w=${width}:h='max(2,min(${height},trunc(${width}*ih/iw/2)*2))':flags=bicubic,${pad}`;
  if (clip.fit === "stretch-y") return `scale=w='max(2,min(${width},trunc(${height}*iw/ih/2)*2))':h=${height}:flags=bicubic,${pad}`;
  return clip.fit === "cover"
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=bicubic,crop=${width}:${height},${blur}format=yuva420p`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=bicubic,${pad}`;
}

/**
 * Monta o comando do ffmpeg a partir da timeline (função pura, testável).
 * Imagem: trilhas de vídeo visíveis, a de cima cobre a de baixo (como no preview).
 * Som: vídeos e áudios de trilhas não silenciadas, com velocidade, volume e fades.
 */
export function buildRenderPlan(
  state: TimelineState, media: MediaItem[], probes: Map<string, ProbeInfo>, settings: RenderSettings, duration: number,
  captionStyle: CaptionStyle | null = null, texts: Map<string, TextRender> = new Map(), captionFont: CaptionFontInfo | null = null,
  /** Arquivo .cube já preparado de cada clipe com LUT (por id do clipe). */
  luts: Map<string, string> = new Map(),
  /** Recorte da IA de cada clipe com o fundo removido (por id do clipe). */
  mattes: Map<string, MatteInfo> = new Map(),
  /** Som melhorado (voiceKey → arquivo) dos clipes com "Melhorar voz". */
  voices: Map<string, string> = new Map(),
): RenderPlan {
  const { width, height, fps } = settings;
  const mediaById = new Map(media.map((item) => [item.id, item]));
  const trackById = new Map(state.tracks.map((track) => [track.id, track]));
  const trackOrder = new Map(state.tracks.map((track, index) => [track.id, index]));
  const warnings: string[] = [];
  const inputs: string[] = [];
  const sources = new Set<string>();
  const chains: string[] = [];
  const total = Math.max(0.1, duration);

  // Clipes renderizáveis, de baixo para cima e em ordem de tempo.
  const clips = [...state.clips]
    .filter((clip) => clip.start < total - 1e-6)
    .sort((a, b) => (trackOrder.get(a.trackId) ?? 0) - (trackOrder.get(b.trackId) ?? 0) || a.start - b.start);

  let missing = 0;
  let overlays = 0;
  let current = "base";
  const audioLabels: string[] = [];
  chains.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${num(total)},format=yuv420p[base]`);

  const ducking = activeDucking(state.tracks);
  const voice = ducking ? voiceRanges(state.clips.filter((clip) => clip.start < total), ducking.voiceTracks, ducking.ducking.fade) : [];

  let textLayers = 0;
  // Pedaços vizinhos do mesmo arquivo saem de uma leitura só (abrir um por pedaço esgota a memória).
  const canJoin = (clip: TimelineClip) => ["video", "audio"].includes(mediaById.get(clip.mediaId)?.kind ?? "");
  joinRuns(clips, state.clips, canJoin).forEach(({ clip: source, pieces }) => {
    const track = trackById.get(source.trackId);
    // Texto: a "mídia" é o PNG desenhado pelo editor (sem ele, ainda não foi preparado: fica de fora).
    const textRender = source.text ? texts.get(source.id) : undefined;
    if (source.text) {
      if (track?.kind === "video" && !track.hidden) textLayers++;
      if (!textRender) return;
    }
    const item: MediaItem | undefined = source.text
      ? { id: `text:${source.id}`, file: null, path: textRender!.path, url: "", name: "Texto", kind: "image", size: 0 }
      : mediaById.get(source.mediaId);
    // Aumento já desenhado nas letras: a posição só aplica o que falta.
    const clip = textRender && textRender.scale !== 1
      ? { ...scaleSizes(source, 1 / textRender.scale), ...(source.placement ? { placement: { ...source.placement, scale: source.placement.scale / textRender.scale } } : {}) } : source;
    if (!item || !track) return;
    if (item.missing || !item.path) { missing++; return; }
    const probe = source.text ? { hasVideo: true, hasAudio: false } : probes.get(item.path) ?? { hasVideo: item.kind !== "audio", hasAudio: item.kind !== "image" };
    const length = Math.min(clip.duration, total - clip.start);
    const speed = clipSpeed(clip);
    const showsImage = track.kind === "video" && !track.hidden && item.kind !== "audio" && probe.hasVideo;
    const hasSound = trackAudible(track, state.tracks) && item.kind !== "image" && probe.hasAudio;
    if (!showsImage && !hasSound) return;
    // Transição para o próximo clipe: a imagem deste continua por baixo durante ela (o som não).
    const extension = showsImage ? Math.max(0, Math.min(extensionAfter(clip, state.clips), total - clip.start - length)) : 0;
    const visible = length + extension;

    const index = inputs.filter((arg) => arg === "-i").length;
    // Melhorar voz: o som sai da cópia (mesmos tempos da mídia); a imagem continua vindo do original.
    const improved = hasSound && clip.voice ? voices.get(voiceKey(item.path, clip.voice)) : undefined;
    if (improved) sources.add(improved);
    const cut = ["-ss", num(clip.inPoint), "-t", num((pieces ? pieces[pieces.length - 1].to : visible * speed) + 0.5), "-i"];
    if (!source.text && (showsImage || !improved)) sources.add(item.path);
    // GIF: animação repetida até o fim do clipe; outras imagens: um quadro repetido.
    if (textRender?.rate) inputs.push("-framerate", num(textRender.rate), "-start_number", "0", "-i", item.path);
    else if (item.kind === "image" && isGif(item.path)) inputs.push("-stream_loop", "-1", "-t", num(visible * speed + 0.1), "-i", item.path);
    else if (item.kind === "image") inputs.push("-loop", "1", "-framerate", String(fps), "-t", num(visible), "-i", item.path);
    else if (showsImage || !improved) inputs.push(...cut, item.path);
    const soundInput = improved ? inputs.filter((arg) => arg === "-i").length : index;
    if (improved) inputs.push(...cut, improved);

    // Recorte da IA: mais uma entrada, lida nos mesmos tempos da mídia.
    const matte = showsImage && clip.matte && !source.text ? mattes.get(clip.id) : undefined;
    const matteInput = inputs.filter((arg) => arg === "-i").length;
    if (matte) {
      const file = clip.matte!.fill ? matte.filled : matte.file;
      if (matte.still) inputs.push("-loop", "1", "-framerate", String(fps), "-t", num(visible), "-i", file);
      else inputs.push("-f", "mjpeg", "-framerate", matte.fps.toFixed(6), "-i", file);
    }

    if (showsImage) {
      let label = `v${overlays}`;
      // Máquina de escrever: a sequência acaba no texto inteiro, que fica parado até o fim.
      const timing = textRender?.rate
        ? `setpts=PTS-STARTPTS,fps=${fps},tpad=stop_mode=clone:stop_duration=${num(visible)},trim=duration=${num(visible)}`
        // GIF: repete e anda na velocidade do clipe (igual ao preview).
        : item.kind === "image" && isGif(item.path)
        ? `trim=duration=${num(visible * speed)},setpts=(PTS-STARTPTS)/${num(speed)}`
        : item.kind === "image"
        ? `trim=duration=${num(visible)},setpts=PTS-STARTPTS`
        // Vários pedaços: fica só o que está neles, e cada um anda para trás o que foi pulado até ali.
        : pieces
        ? `select='${sumExpr(pieces.map(({ from, to }) => `gte(t,${num(from - 0.001)})*lt(t,${num(to - 0.001)})`))}',`
          + `setpts='(PTS-(${sumExpr(pieces.slice(1).map(({ from }, i) => `${num(from - pieces[i].to)}*gte(T,${num(from - 0.001)})`))})/TB)/${num(speed)}',`
          + `fps=${fps}:start_time=0,tpad=stop_mode=clone:stop_duration=0.2,trim=duration=${num(visible)}`
        : `trim=duration=${num(visible * speed)},setpts=(PTS-STARTPTS)/${num(speed)}`;
      // Vídeo que acaba antes do fim da transição: segura o último quadro.
      const hold = extension > 0 && item.kind !== "image" ? `,tpad=stop_mode=clone:stop_duration=${num(extension)},trim=duration=${num(visible)}` : "";
      // Correção de cor antes do enquadramento (em RGBA, mantém a transparência).
      const color = isNeutralColor(clip.color) ? "" : `,${colorFilters(clip.color!).join(",")}`;
      // Chroma key antes da cor (some a cor do fundo original, como no preview).
      // Corte (pedaço da mídia) primeiro, como no preview.
      const cropped = !source.text && !isFullCrop(clip.crop) ? `,${cropFilter(clip.crop!)}` : "";
      const keyed = clip.chroma && !source.text ? `,${chromaFilters(clip.chroma).join(",")}` : "";
      // LUT entre o chroma key e a correção de cor, como no preview.
      const graded = luts.has(clip.id) && !source.text ? `,${lutFilters(luts.get(clip.id)!).join(",")}` : "";
      // Pixelar (transição): na entrada deste clipe e/ou na saída para o próximo.
      const incomingTransition = effectiveTransition(clip, state.clips)?.transition;
      const outgoingTr = extension > 0 ? outgoingTransition(clip, state.clips) : null;
      const pixelTerms: string[] = [];
      if (incomingTransition?.type === "pixelate") pixelTerms.push(pixelBlockExprs(`clip(t/${num(incomingTransition.duration)},0,1)`).in);
      if (outgoingTr?.type === "pixelate") pixelTerms.push(pixelBlockExprs(`clip((t-${num(length)})/${num(outgoingTr.duration)},0,1)`).out);
      const pixelate = pixelTerms.length ? `,${pixelateFilters(pixelTerms.join("+"), width, height).join(",")}` : "";
      const backdrop = !source.text && clip.backdrop ? clip.backdrop : 0;
      let prepared = `[${index}:v]${timing},fps=${fps}${hold}${cropped}${keyed}${graded}${color},`;
      if (matte) {
        // Primeiro quadro que a mídia mostra a partir do ponto de entrada → quadro do recorte.
        const first = Math.max(0, Math.ceil(Number(num(clip.inPoint)) * matte.fps - 0.05) - Math.round(matte.start * matte.fps));
        const matteTiming = matte.still ? `${timing},fps=${fps}`
          : `trim=start_frame=${Math.min(first, matte.frames - 1)},setpts=(PTS-STARTPTS)/${num(speed)},fps=${fps},tpad=stop_mode=clone:stop_duration=${num(visible)},trim=duration=${num(visible)}`;
        const id = overlays;
        chains.push(`[${matteInput}:v]${matteTiming},scale=${matte.width}:${matte.height}:flags=bicubic,format=gray${edgeFilter(clip.matte!.edge)}${cropped}[mt${id}]`);
        chains.push(`[${index}:v]${timing},fps=${fps}${hold},scale=${matte.width}:${matte.height}${cropped}${keyed},format=rgba[ms${id}]`);
        // A transparência que a mídia já tem (PNG, chroma key) continua valendo.
        if (item.kind === "image" || clip.chroma) {
          chains.push(`[ms${id}]split[ma${id}][mb${id}]`, `[mb${id}]alphaextract,format=gray[mo${id}]`, `[mo${id}][mt${id}]blend=all_mode=multiply[mm${id}]`, `[ma${id}][mm${id}]alphamerge[mk${id}]`);
        } else chains.push(`[ms${id}][mt${id}]alphamerge[mk${id}]`);
        prepared = `[mk${id}]null${graded}${color},`;
      }
      if (backdrop) {
        // Fundo desfocado: a mesma mídia segue por dois caminhos, o normal (ca) e o do fundo (cb).
        chains.push(`${prepared}split[ca${overlays}][cb${overlays}]`);
        prepared = `[ca${overlays}]`;
      }
      prepared += `${fitFilter(clip, width, height)}${pixelate},setsar=1`;
      // Posição/tamanho/rotação (edição no preview): por último, por fora do movimento.
      // Com keyframes, a camada já sai num quadro inteiro, com tudo no lugar.
      const animated = hasKeys(clip, PLACEMENT_CHANNELS);
      const placed = animated || isIdentity(clip.placement) ? { filters: [], x: "0", y: "0" } : placementFilters(clip.placement!, width, height);
      if (!placed && !backdrop) return; // ficou toda fora do quadro
      const place = placed?.filters.length ? `,${placed.filters.join(",")}` : "";
      const transition = effectiveTransition(clip, state.clips);
      const moves = { incoming: transition?.transition, outgoing: outgoingTr };
      const transform = clipTransformExpr(clip, length, moves);
      // Ken Burns e entrada/saída: em resolução dobrada (até 1080p) para o movimento não tremer.
      const factor = width * height <= 1920 * 1080 ? 2 : 1;
      // Com fundo desfocado, a mídia pronta (pl) ainda vai por cima dele antes de entrar na montagem.
      // Mesclagem com posição: a camada também vira um quadro inteiro (transparente em volta) antes de misturar.
      const framed = !backdrop && Boolean(clip.blend && placed && (placed.x !== "0" || placed.y !== "0"));
      // Opacidade: por último, na camada pronta (com o fundo desfocado, no conjunto).
      const faded = clip.opacity !== undefined || hasKeys(clip, ["opacity"]);
      const ready = faded ? `[op${overlays}]` : `,setpts=PTS+${num(clip.start)}/TB[${label}]`;
      const finish = backdrop || framed ? `[pl${overlays}]` : ready;
      if (!placed) chains.push(`${prepared},nullsink`);
      else if (animated) {
        const id = `k${overlays}`, size = { width, height, fps, length: visible };
        chains.push(`${prepared}[f${overlays}]`);
        if (transform) chains.push(...motionFilters(transform, `f${overlays}`, `m${overlays}`, String(overlays), { ...size, factor }), `[m${overlays}]format=yuva420p[n${overlays}]`);
        chains.push(...keyedPlacementFilters(clip, `${transform ? "n" : "f"}${overlays}`, id, id, size), `[${id}]format=yuva420p${finish}`);
      }
      else if (!transform) chains.push(`${prepared}${place}${finish}`);
      else {
        chains.push(`${prepared}[f${overlays}]`);
        chains.push(...motionFilters(transform, `f${overlays}`, `m${overlays}`, String(overlays), { width, height, fps, length: visible, factor }));
        chains.push(`[m${overlays}]format=yuva420p${place}${finish}`);
      }
      if (backdrop) {
        // O fundo ocupa o quadro e só acompanha o movimento da transição (não o Ken Burns nem a posição da mídia).
        const id = `b${overlays}`;
        const slide = clipTransformExpr({ duration: clip.duration }, length, moves);
        chains.push(`[cb${overlays}]${backdropFilters(backdrop, width, height).join(",")}${pixelate},setsar=1[${slide ? `f${id}` : `bk${overlays}`}]`);
        if (slide) chains.push(...motionFilters(slide, `f${id}`, `bk${overlays}`, id, { width, height, fps, length: visible, factor }));
        chains.push(placed
          ? `[bk${overlays}][pl${overlays}]overlay=x='${placed.x}':y='${placed.y}':eof_action=pass${ready}`
          : `[bk${overlays}]null${ready}`);
      }
      if (framed) {
        chains.push(`color=c=black@0:s=${width}x${height}:r=${fps}:d=${num(visible)},format=yuva420p[bk${overlays}]`);
        chains.push(`[bk${overlays}][pl${overlays}]overlay=x='${placed!.x}':y='${placed!.y}':eof_action=pass${ready}`);
      }
      if (faded) {
        chains.push(...opacityFilters(clip, `op${overlays}`, `oq${overlays}`, `q${overlays}`, { width, height, fps, length: visible }));
        chains.push(`[oq${overlays}]setpts=PTS+${num(clip.start)}/TB[${label}]`);
      }
      if (clip.blend) {
        chains.push(...blendFilters(clip.blend, current, label, String(overlays), num(clip.start), num(clip.start + visible)));
        current = `bu${overlays}`;
        label = `bl${overlays}`;
      }
      const next = `o${overlays}`;
      const at = backdrop || framed || !placed || (placed.x === "0" && placed.y === "0") ? "" : `x='${placed.x}':y='${placed.y}':`;
      const overlay = `overlay=${at}eof_action=pass:enable='between(t,${num(clip.start)},${num(clip.start + visible)})'`;
      const transitionPlanes = transition ? transitionBlendExprs(transition.transition.type, clip.start, transition.transition.duration) : null;
      const transitionBlends = Boolean(transitionPlanes && transitionPlanes.some((plane) => plane !== "A"));
      if (transform?.fades || transitionBlends) {
        // Mistura "com" (A) e "sem" (B) esta camada: fades revelando as camadas de baixo e a transição
        // do clipe anterior (que continua por baixo). Só nos trechos em que acontecem.
        let planes: [string, string, string] = ["A", "A", "A"];
        const enable: string[] = [];
        if (transform?.fades) {
          const { inDur, outDur } = effectiveAnimations({ ...clip, duration: length });
          const windows: [number, number][] = [];
          if (clip.animIn && inDur > 0) windows.push([clip.start, clip.start + inDur]);
          if (clip.animOut && outDur > 0) windows.push([clip.start + length - outDur, clip.start + length]);
          // Piscar: a opacidade muda o clipe todo.
          if (loopFades(clip.loop)) windows.splice(0, windows.length, [clip.start, clip.start + length]);
          const blend = fadeBlend(transform.opacity, clip.start, windows);
          planes = [blend.expr, blend.expr, blend.expr];
          if (blend.enable) enable.push(blend.enable);
        }
        if (transition && transitionPlanes && transitionBlends) {
          const { duration } = transition.transition;
          const exprs = transitionPlanes;
          const inside = `between(T,${num(clip.start)},${num(clip.start + duration)})`;
          planes = planes.map((other, i) => other === "A" ? exprs[i] : `if(${inside},${exprs[i]},${other})`) as [string, string, string];
          enable.push(`between(t,${num(clip.start)},${num(clip.start + duration)})`);
        }
        chains.push(`[${current}]split[keep${overlays}][under${overlays}]`);
        chains.push(`[under${overlays}][${label}]${overlay}[ov${overlays}]`);
        chains.push(`[ov${overlays}][keep${overlays}]blend=c0_expr='${planes[0]}':c1_expr='${planes[1]}':c2_expr='${planes[2]}':enable='${enable.join("+")}'[${next}]`);
      } else {
        chains.push(`[${current}][${label}]${overlay}[${next}]`);
      }
      current = next;
      overlays++;
    }

    if (hasSound) {
      const gain = clipVolume(clip) * trackVolume(track);
      const fades = effectiveFades({ ...clip, duration: length });
      const filters = [...(pieces ? [] : [`atrim=duration=${num(length * speed)}`, "asetpts=PTS-STARTPTS"]), ...tempoChain(speed),
        "aresample=48000", "aformat=channel_layouts=stereo"];
      if (Math.abs(gain - 1) > 1e-6) filters.push(`volume=${num(gain)}`);
      const levels = keysOf(clip, "volume");
      if (levels.length) filters.push("asetnsamples=n=256", `volume=eval=frame:volume='${keysExpr("volume", levels)}'`);
      if (fades.fadeIn > 0) filters.push(`afade=t=in:st=0:d=${num(fades.fadeIn)}`);
      if (fades.fadeOut > 0) filters.push(`afade=t=out:st=${num(length - fades.fadeOut)}:d=${num(fades.fadeOut)}`);
      filters.push(`atrim=duration=${num(length)}`);
      if (clip.start > 0) filters.push(`adelay=delays=${Math.round(clip.start * 1000)}:all=1`);
      // Abaixa sob a voz (ducking): só nas trilhas que não são de voz; t = tempo da timeline.
      if (ducking && !ducking.voiceTracks.has(clip.trackId) && voice.length) filters.push(`volume=eval=frame:volume='${duckGainExpr(voice, ducking.ducking)}'`);
      const label = `a${audioLabels.length}`;
      if (pieces) {
        const part = (i: number) => `${label}p${i}`;
        chains.push(`[${soundInput}:a]asplit=${pieces.length}${pieces.map((_, i) => `[${part(i)}]`).join("")}`,
          ...pieces.map(({ from, to }, i) => `[${part(i)}]atrim=start=${num(from)}:end=${num(to)},asetpts=PTS-STARTPTS[${part(i)}t]`),
          `${pieces.map((_, i) => `[${part(i)}t]`).join("")}concat=n=${pieces.length}:v=0:a=1[${label}j]`);
      }
      chains.push(`[${pieces ? `${label}j` : `${soundInput}:a`}]${filters.join(",")}[${label}]`);
      audioLabels.push(label);
    }
  });

  // Legendas gravadas por cima de tudo (libass).
  const ass = captionStyle ? buildAssCaptions(state.captions.filter((caption) => caption.start < total), captionStyle, { width, height }, captionFont) : null;
  if (ass) {
    chains.push(`[${current}]ass=filename='{{ASS_FILE}}'{{FONTS_DIR}}[subs]`);
    current = "subs";
  }
  chains.push(`[${current}]format=yuv420p[vout]`);
  if (audioLabels.length) {
    // Silêncio até o fim do vídeo, com duração finita (apad sem limite gera tempos inválidos).
    // Normalizar: volume final no padrão das redes (−14 LUFS, pico −1,5 dB); o loudnorm sai em 192 kHz.
    const loud = settings.normalize ? "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000," : "";
    const pad = `${loud}apad=whole_dur=${num(total)},atrim=duration=${num(total)},asetpts=N/SR/TB`;
    chains.push(audioLabels.length === 1
      ? `[${audioLabels[0]}]${pad}[aout]`
      : `${audioLabels.map((label) => `[${label}]`).join("")}amix=inputs=${audioLabels.length}:normalize=0:dropout_transition=0,${pad}[aout]`);
  }

  if (missing) warnings.push(`${missing} clipe(s) com mídia não vinculada ficaram de fora.`);
  if (!overlays && !textLayers) warnings.push("Nenhuma imagem visível: o vídeo sairá preto.");

  const outputWith = (encoder: string[]) => [
    "-map", "[vout]",
    ...(audioLabels.length ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"] : ["-an"]),
    ...encoder,
    "-r", String(fps), "-t", num(total), "-movflags", "+faststart",
  ];
  const outputArgs = outputWith(settings.encoder ? gpuArgs(settings.encoder, settings) : cpuArgs(settings));
  const fallbackArgs = settings.encoder ? outputWith(cpuArgs(settings)) : null;
  return { inputs, filter: chains.join(";\n"), outputArgs, fallbackArgs, sources: [...sources], duration: total, warnings, ass };
}

/** Clipes sem caminho de arquivo (importados só no navegador) não podem ser exportados. */
export const clipsWithoutFile = (clips: TimelineClip[], media: MediaItem[]) =>
  clips.filter((clip) => { if (clip.text) return false; const item = media.find((entry) => entry.id === clip.mediaId); return !item || !item.path || item.missing; });

/** Fim do vídeo: o último clipe (legendas além do último clipe também contam). */
export const renderDuration = (state: TimelineState) =>
  Math.max(0, ...state.clips.map(clipEnd), ...state.captions.map((caption) => caption.end));
