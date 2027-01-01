import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { MonitorPlay } from "lucide-react";
import { Fragment } from "react";
import type { ClipPlacement, MediaItem, TimelineClip, Track } from "../types";
import { clipsAt } from "../lib/tracks";
import { runIds } from "../lib/runs";
import { catchUpRate } from "../lib/previewSync";
import { useVoices, voiceUrl } from "../lib/voiceStore";
import { clipSpeed } from "../lib/timeline";
import { activeDucking, clipGainAt, duckGainAt, trackAudible, trackVolume, voiceRanges } from "../lib/audio";
import { clipFrameAt, DEFAULT_FIT, frameTransform } from "../lib/effects";
import { animationTransform, clipAnimationAt } from "../lib/animations";
import { effectiveTransition, motionTransform, pixelBlocks, transitionLook, transitionMotion, transitionProgress, type TransitionMotion } from "../lib/transitions";
import { contrastFactor, isNeutralColor, svgMatrixValues } from "../lib/color";
import { bakedScale, drawText, textBoxFraction } from "../lib/textRender";
import { ensureFont } from "../lib/fonts";
import { typedChars } from "../lib/text";
import type { ClipText } from "../types";
import { applyPixelEffects, type PixelEffects } from "../lib/pixelEffects";
import { useLuts } from "../lib/lutStore";
import { readableUrl } from "../lib/chromaSource";
import { applyMatte, edgeTable } from "../lib/matteCore";
import { loadMatteFrames, matteOf, useMattes, type MatteFrames } from "../lib/matteStore";
import { croppedAspect, cropViewBox, FULL_CROP } from "../lib/crop";
import { blurSigma } from "../lib/blur";
import { blendCss } from "../lib/blend";
import GifCanvas from "./GifCanvas";

const isGifItem = (item: MediaItem) => /\.gif$/i.test(item.path ?? item.name);
import { cleanPlacement, contentSize, hitsPlaced, placedBox, placedCorners, placementTransform, snapBox, snapRotation, snapValue } from "../lib/placement";
import { largestScale, opacityAt, placementAt } from "../lib/keyframes";
import { DEFAULT_GUIDES, type PreviewGuides } from "../lib/guides";

/** Tolerância de dessincronia antes de reposicionar a mídia (segundos). */
const PAUSED_TOLERANCE = 0.04;
const PLAYING_TOLERANCE = 0.3;

type SyncedMediaProps = {
  kind: "video" | "audio";
  url: string;
  clip: TimelineClip;
  playhead: number;
  playing: boolean;
  muted: boolean;
  /** Volume no instante do playhead (0–1), já com fades e volume da trilha. */
  volume: number;
  visible: boolean;
  style?: CSSProperties;
  onAspect?: (aspect: number) => void;
  /** O elemento de vídeo (para o chroma key desenhar a partir dele). */
  onElement?: (element: HTMLVideoElement | null) => void;
  /** Chroma key: abre com CORS para o canvas poder ler os pixels (arquivo do disco é outra origem). */
  crossOrigin?: "anonymous";
};

/** Um <video>/<audio> que segue o playhead da timeline (respeitando o ponto de entrada do clipe). */
function SyncedMedia({ kind, url, clip, playhead, playing, muted, volume, visible, style, onAspect, onElement, crossOrigin }: SyncedMediaProps) {
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const lastClip = useRef(clip.id);
  const correcting = useRef(false);
  const speed = clipSpeed(clip);
  const expected = Math.max(0, clip.inPoint + (playhead - clip.start) * speed);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Passou para o próximo pedaço da mesma mídia: vai direto para o ponto dele, por menor que seja o salto.
    const jumped = lastClip.current !== clip.id;
    lastClip.current = clip.id;
    element.muted = muted;
    const level = Math.min(1, Math.max(0, volume));
    if (Math.abs(element.volume - level) > 0.001) element.volume = level;
    // Vídeo com o próprio som não precisa: os dois andam juntos.
    const drift = expected - element.currentTime;
    const catchUp = playing && !element.paused && !element.seeking && (kind === "audio" || muted) ? catchUpRate(drift / speed, correcting.current, muted) : 1;
    correcting.current = catchUp !== 1;
    const rate = Math.round(speed * catchUp * 100) / 100;
    if (element.playbackRate !== rate) element.playbackRate = rate;
    if (!playing) {
      if (!element.paused) element.pause();
      if (Math.abs(element.currentTime - expected) > PAUSED_TOLERANCE) element.currentTime = expected;
      return;
    }
    if (element.paused) {
      element.currentTime = expected;
      element.play().catch(() => undefined);
    } else if (Math.abs(element.currentTime - expected) > (jumped ? 0.03 : PLAYING_TOLERANCE)) {
      element.currentTime = expected;
    }
  });

  useEffect(() => () => ref.current?.pause(), []);
  useEffect(() => { onElement?.(ref.current); return () => onElement?.(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return kind === "video"
    ? <video ref={ref} className={visible ? "preview-media" : "hidden-media"} style={style} src={url} preload="auto" playsInline crossOrigin={crossOrigin}
        onLoadedMetadata={(event) => { const v = event.currentTarget; if (v.videoWidth && v.videoHeight) onAspect?.(v.videoWidth / v.videoHeight); }} />
    : <audio ref={ref} src={url} preload="auto" />;
}

/** Lado maior do canvas dos efeitos: leve enquanto toca, mais nítido parado (só com LUT). */
const EFFECT_SIZE = 720;
const STILL_EFFECT_SIZE = 1280;

/**
 * Chroma key e LUT no preview: desenha a imagem/o quadro do vídeo num canvas (tamanho natural, com limite)
 * e aplica a mesma conta do ffmpeg (colorkey + despill, lut3d). O CSS (encaixar/preencher, movimento, cor) continua igual.
 */
function EffectCanvas({ source: given, url, chroma, lut, lutStrength, matte, edge = 0, style }: { source: HTMLVideoElement | null; url?: string; style: CSSProperties; matte?: MatteFrames; edge?: number } & PixelEffects) {
  const ref = useRef<HTMLCanvasElement>(null);
  const matteCanvas = useRef<HTMLCanvasElement | null>(null);
  // Imagem: carrega a sua própria cópia (o vídeo vem do elemento que já toca).
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!url) { setImage(null); return; }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => setImage(img);
    img.src = url;
    return () => { img.onload = null; };
  }, [url]);
  const source: HTMLVideoElement | HTMLImageElement | null = url ? image : given;
  useEffect(() => {
    if (!source) return;
    let frame = 0;
    let last = "";
    const table = edgeTable(edge);
    // Tempo exato do quadro na tela (o relógio do vídeo anda um pouco na frente dele): o recorte tem que ser o do mesmo quadro.
    let shown: number | null = null, watching = 0;
    const element = source instanceof HTMLVideoElement && matte && "requestVideoFrameCallback" in source ? source : null;
    const watch = () => { watching = element!.requestVideoFrameCallback((_, info) => { shown = info.mediaTime; watch(); }); };
    if (element) watch();
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const canvas = ref.current;
      const video = source instanceof HTMLVideoElement ? source : null;
      const w = video ? video.videoWidth : (source as HTMLImageElement).naturalWidth;
      const h = video ? video.videoHeight : (source as HTMLImageElement).naturalHeight;
      if (!canvas || !w || !h || (video && video.readyState < 2)) return;
      const limit = (lut || matte) && (!video || video.paused) ? STILL_EFFECT_SIZE : EFFECT_SIZE;
      // Parado, espera o recorte certo; tocando, o vizinho serve se ele ainda não abriu.
      const time = video ? (shown !== null && Math.abs(shown - video.currentTime) < 0.25 ? shown : video.currentTime) : 0;
      const cut = matte?.at(time);
      if (matte && !cut) return;
      const key = `${video ? `${video.currentTime}:${shown}` : "img"}:${w}x${h}:${limit}:${cut?.index}`;
      if (key === last) return;
      last = key;
      const scale = Math.min(1, limit / Math.max(w, h));
      const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.clearRect(0, 0, cw, ch);
      ctx.drawImage(source, 0, 0, cw, ch);
      // Mídia sem permissão de leitura (canvas "contaminado"): mostra sem os efeitos, em vez de travar.
      try {
        const pixels = ctx.getImageData(0, 0, cw, ch);
        applyPixelEffects(pixels.data, { chroma, lut, lutStrength });
        if (cut) {
          const mask = matteCanvas.current ??= document.createElement("canvas");
          if (mask.width !== cw || mask.height !== ch) { mask.width = cw; mask.height = ch; }
          const maskCtx = mask.getContext("2d", { willReadFrequently: true })!;
          maskCtx.drawImage(cut.image, 0, 0, cw, ch);
          applyMatte(pixels.data, maskCtx.getImageData(0, 0, cw, ch).data, table);
        }
        ctx.putImageData(pixels, 0, 0);
      } catch { /* fica a imagem original */ }
    };
    frame = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(frame); if (element) element.cancelVideoFrameCallback(watching); };
  }, [source, chroma, lut, lutStrength, matte, edge]);
  return <canvas ref={ref} className="preview-media" style={style} />;
}

/**
 * Filtro de desfoque com a mesma conta da exportação: a mídia (retângulo `box`, em px do elemento) desfoca sem
 * clarear nas bordas. O desfoque comum "vaza" para fora; aqui o que vazou é compensado (divide pela cobertura,
 * somando a série 1 + q + q² + …, com q = 1 − cobertura) e a sobra é cortada. Transparência de PNG/texto fica suave.
 */
function BlurFilter({ id, sigma, box }: { id: string; sigma: number; box: { x: number; y: number; w: number; h: number } }) {
  return <filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
    <feFlood x={box.x} y={box.y} width={box.w} height={box.h} floodColor="#fff" result="box" />
    <feGaussianBlur in="box" stdDeviation={sigma} result="cover" />
    <feFlood floodColor="#fff" result="all" />
    <feComposite in="all" in2="cover" operator="arithmetic" k1={0} k2={1} k3={-1} k4={0} result="q0" />
    <feGaussianBlur in="SourceGraphic" stdDeviation={sigma} result="r0" />
    {[0, 1, 2, 3].map((i) => <Fragment key={i}>
      <feComposite in={`r${i}`} in2={`q${i}`} operator="arithmetic" k1={1} k2={1} k3={0} k4={0} result={`r${i + 1}`} />
      <feComposite in={`q${i}`} in2={`q${i}`} operator="arithmetic" k1={1} k2={0} k3={0} k4={0} result={`q${i + 1}`} />
    </Fragment>)}
    <feComposite in="r4" in2="box" operator="in" />
  </filter>;
}

/** Tamanho do canvas do fundo desfocado: quanto mais forte o desfoque, menor ele pode ser (o desvio fica em ~3 px). */
function backdropSize(amount: number, frame: { width: number; height: number }) {
  const k = Math.min(1, 3 / Math.max(0.01, blurSigma(amount, frame.width, frame.height)));
  return { width: Math.max(2, Math.round(frame.width * k)), height: Math.max(2, Math.round(frame.height * k)) };
}

/**
 * Fundo desfocado: copia o que a camada está mostrando (imagem, vídeo, GIF, já com chroma key e LUT)
 * para um canvas pequeno atrás dela, preenchendo o quadro, e desfoca ali mesmo (leve enquanto o vídeo toca).
 */
function WithBackdrop({ clip, size, style, opacity, blend, children }: { clip: TimelineClip; blend?: CSSProperties; size: { width: number; height: number }; style: CSSProperties; opacity: number; children: ReactNode }) {
  const groupRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { width, height } = size;
  const look = JSON.stringify([clip.id, clip.color, clip.backdrop, clip.crop]);
  useEffect(() => {
    let frame = 0;
    let last = "";
    let lastSource: Element | null = null;
    const crop = clip.crop ?? FULL_CROP;
    const filter = `${isNeutralColor(clip.color) ? "" : `url(#cc-${clip.id}) `}url(#bd-${clip.id})`;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      const source = groupRef.current?.querySelector<HTMLImageElement | HTMLVideoElement | HTMLCanvasElement>(".preview-layer .preview-media");
      if (!canvas || !source) return;
      const video = source instanceof HTMLVideoElement ? source : null, image = source instanceof HTMLImageElement ? source : null;
      if ((video && video.readyState < 2) || (image && !image.complete)) return;
      const w = (video ? video.videoWidth : image ? image.naturalWidth : source.width) * crop.w;
      const h = (video ? video.videoHeight : image ? image.naturalHeight : source.height) * crop.h;
      if (!w || !h) return;
      // Canvas (GIF, chroma key, LUT) pode mudar a qualquer hora: copia sempre. Os outros, só quando mudam.
      const key = video ? `${video.currentTime}:${w}x${h}` : image ? `${image.currentSrc}:${w}x${h}` : "";
      if (key && key === last && source === lastSource) return;
      last = key;
      lastSource = source;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      // Preencher: o maior pedaço central da mídia (já cortada) com a proporção do quadro.
      const scale = Math.max(width / w, height / h), sw = width / scale, sh = height / scale;
      ctx.clearRect(0, 0, width, height);
      ctx.filter = "none"; // força ler o filtro de novo (o conteúdo dele muda com os ajustes)
      ctx.filter = filter;
      ctx.drawImage(source, w * crop.x / crop.w + (w - sw) / 2, h * crop.y / crop.h + (h - sh) / 2, sw, sh, 0, 0, width, height);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [look, width, height]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={groupRef} className="preview-backdrop-group" style={{ ...blend, ...(opacity < 1 ? { opacity } : {}) }}>
    <canvas ref={canvasRef} className="preview-backdrop" width={width} height={height} style={style} />
    {children}
  </div>;
}

/** Texto desenhado num canvas do tamanho do quadro (mesmo desenho da exportação). */
function TextCanvas({ text, frame, scale, chars, style }: { text: ClipText; frame: { width: number; height: number }; scale: number; chars: number; style: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [fontReady, setFontReady] = useState(0);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(2, Math.round(frame.width * dpr)), height = Math.max(2, Math.round(frame.height * dpr));
  useEffect(() => {
    let alive = true;
    void ensureFont(text.style.font, text.style.weight, text.style.italic).then(() => { if (alive) setFontReady((n) => n + 1); });
    return () => { alive = false; };
  }, [text.style.font, text.style.weight, text.style.italic]);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (ctx) drawText(ctx, text, width, height, { scale, chars });
  }, [text, width, height, scale, chars, fontReady]);
  return <canvas ref={ref} className="preview-media preview-text" width={width} height={height} style={style} />;
}

type Props = {
  media: MediaItem[];
  tracks: Track[];
  clips: TimelineClip[];
  playhead: number;
  playing: boolean;
  /** Proporção do quadro (largura / altura). */
  frameAspect: number;
  selectedClipId: string | null;
  onSelectClip: (clipId: string | null) => void;
  /** Nova posição durante o arraste; `gesture` junta o arraste inteiro num só passo de desfazer. */
  onPlacement: (clipId: string, placement: ClipPlacement, gesture: string) => void;
  /** Sem som nenhum (gravando narração com o projeto silenciado). */
  silent?: boolean;
  /** Guias e ímã (ligadas/desligadas pelo usuário). */
  guides?: PreviewGuides;
};

type Layer = { clip: TimelineClip; item: MediaItem; track: Track };
type Drag = {
  mode: "move" | "scale" | "rotate";
  clipId: string;
  gesture: string;
  start: { x: number; y: number };
  startPlacement: ClipPlacement;
  center: { x: number; y: number };
  startDistance: number;
  startAngle: number;
};

const isStretched = (clip: TimelineClip) => clip.fit === "stretch" || clip.fit === "stretch-x" || clip.fit === "stretch-y";
const HANDLE_RADIUS = 9;
const ROTATE_OFFSET = 26;
let gestureCount = 0;

/**
 * Monitor do programa: mostra a composição da timeline no instante do playhead.
 * - Imagem/vídeo: todas as trilhas de vídeo visíveis, empilhadas (a de cima por cima).
 * - Som: vídeos e áudios de todas as trilhas não silenciadas.
 * - Edição direta: clique seleciona o clipe; arraste move, cantos redimensionam, a bolinha de cima gira.
 */
export default function ProgramMonitor({ media, tracks, clips, playhead, playing, frameAspect, selectedClipId, onSelectClip, onPlacement, silent, guides = DEFAULT_GUIDES }: Props) {
  /** Linhas em que o objeto arrastado encaixou (px do quadro). */
  const [snapLines, setSnapLines] = useState<{ x: number[]; y: number[] } | null>(null);
  const mediaById = useMemo(() => new Map(media.map((item) => [item.id, item])), [media]);
  const trackById = useMemo(() => new Map(tracks.map((track) => [track.id, track])), [tracks]);
  const [aspects, setAspects] = useState<Map<string, number>>(new Map());
  /** Elementos de origem dos clipes com chroma key (o canvas desenha a partir deles). */
  /** Cópias legíveis (na memória) das mídias com chroma key, por id da mídia. */
  const [readable, setReadable] = useState<Map<string, string>>(new Map());
  const [sources, setSources] = useState<Map<string, HTMLVideoElement>>(new Map());
  const setSource = (clipId: string, element: HTMLVideoElement | null) =>
    setSources((current) => {
      if ((current.get(clipId) ?? null) === element) return current;
      const next = new Map(current);
      if (element) next.set(clipId, element); else next.delete(clipId);
      return next;
    });
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  /** Área em volta do quadro (o palco), em px a partir do canto do quadro. */
  const [stage, setStage] = useState({ left: 0, top: 0, right: 0, bottom: 0 });
  const [cursor, setCursor] = useState("default");
  const [dragging, setDragging] = useState<Drag["mode"] | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);

  // Tamanho do quadro e do palco na tela (para as alças, que podem ficar fora do quadro).
  useEffect(() => {
    const canvas = surfaceRef.current?.parentElement;
    const stageElement = canvas?.parentElement;
    if (!canvas || !stageElement) return;
    const measure = () => {
      const c = canvas.getBoundingClientRect(), s = stageElement.getBoundingClientRect();
      setFrame({ width: canvas.clientWidth, height: canvas.clientHeight });
      setStage({ left: s.left - c.left - canvas.clientLeft, top: s.top - c.top - canvas.clientTop,
        right: s.right - c.left - canvas.clientLeft, bottom: s.bottom - c.top - canvas.clientTop });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    observer.observe(stageElement);
    return () => observer.disconnect();
  }, []);

  // Texto: não tem arquivo; a "mídia" é o próprio desenho.
  const textItem = (clip: TimelineClip): MediaItem => ({ id: `text:${clip.id}`, file: null, path: null, url: "", name: "Texto", kind: "image", size: 0 });
  const playable = (clip: TimelineClip) => {
    if (clip.text) return textItem(clip);
    const item = mediaById.get(clip.mediaId);
    return item && !item.missing && item.url ? item : null;
  };
  const rememberAspect = (mediaId: string, aspect: number) =>
    setAspects((current) => Math.abs((current.get(mediaId) ?? 0) - aspect) < 1e-6 ? current : new Map(current).set(mediaId, aspect));

  /** Posição, tamanho e rotação do clipe neste instante (com keyframes, mudam ao longo dele). */
  const placementOf = (clip: TimelineClip) => placementAt(clip, playhead - clip.start);

  const active = clipsAt(clips, playhead);
  // Pedaços colados da mesma mídia usam o mesmo elemento (sem piscar no corte).
  const runs = useMemo(() => runIds(clips), [clips]);
  const runOf = (clip: TimelineClip) => runs.get(clip.id) ?? clip.id;
  // Mixagem: solo/mudo e a música abaixando sob a voz (mesma conta da exportação).
  const ducking = useMemo(() => activeDucking(tracks), [tracks]);
  const voice = useMemo(() => ducking ? voiceRanges(clips, ducking.voiceTracks, ducking.ducking.fade) : [], [clips, ducking]);
  const audible = (track: Track | undefined) => trackAudible(track, tracks);
  const gainOf = (clip: TimelineClip) => clipGainAt(clip, playhead) * trackVolume(trackById.get(clip.trackId))
    * (ducking && !ducking.voiceTracks.has(clip.trackId) ? duckGainAt(voice, ducking.ducking, playhead) : 1);

  // Camadas visíveis, de baixo (primeira trilha de vídeo) para cima.
  const layers: Layer[] = [];
  for (const track of tracks) {
    if (track.kind !== "video" || track.hidden) continue;
    const clip = active.find((entry) => entry.trackId === track.id && playable(entry));
    if (clip) layers.push({ clip, item: playable(clip)!, track });
  }
  const layerIds = new Set(layers.map((layer) => layer.clip.id));

  // LUTs dos clipes (o arquivo é lido uma vez; enquanto não abre, a mídia aparece sem ele).
  const luts = useLuts(clips);
  const lutOf = (clip: TimelineClip) => clip.lut && !clip.text && clip.lut.strength > 0 ? luts.get(clip.lut.path) : undefined;

  // Recortes da IA dos clipes perto do playhead (os quadros são lidos do disco uma vez).
  const { list: mattes } = useMattes();
  const [matteFrames, setMatteFrames] = useState<Map<string, MatteFrames>>(new Map());
  const wantedMattes = clips.flatMap((clip) => {
    const info = clip.matte && !clip.text && clip.start < playhead + 10 && clip.start + clip.duration > playhead - 2 ? matteOf(mattes, clip, mediaById.get(clip.mediaId)) : undefined;
    return info ? [{ clipId: clip.id, info, fill: clip.matte!.fill }] : [];
  });
  const matteKey = wantedMattes.map(({ clipId, info, fill }) => `${clipId}=${info.id}:${fill}`).join("|");
  useEffect(() => {
    let alive = true;
    void Promise.all(wantedMattes.map(({ clipId, info, fill }) => loadMatteFrames(info, fill).then((frames) => [clipId, frames] as const)
      .catch((error) => { console.warn("recorte: não foi possível ler", error); return null; })))
      .then((entries) => { if (alive) setMatteFrames(new Map(entries.filter((entry) => entry !== null))); });
    return () => { alive = false; };
  }, [matteKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const matteFor = (clip: TimelineClip) => clip.matte && !clip.text ? matteFrames.get(clip.id) : undefined;

  // Mídias com chroma key ou LUT: prepara a cópia legível (no app, lida pelo Rust; ver chromaSource.ts).
  // LUT costuma estar em todos os clipes: só lê os que estão perto do playhead.
  const nearPlayhead = (clip: TimelineClip) => clip.start < playhead + 10 && clip.start + clip.duration > playhead - 2;
  const keyedItems = clips.filter((clip) => !clip.text && (clip.chroma || ((lutOf(clip) || matteFor(clip)) && nearPlayhead(clip)))).map((clip) => mediaById.get(clip.mediaId))
    .filter((item): item is MediaItem => Boolean(item && !item.missing && item.url));
  const keyedKey = keyedItems.map((item) => item.id).join("|");
  useEffect(() => {
    let alive = true;
    for (const item of keyedItems) {
      if (readable.has(item.id)) continue;
      readableUrl(item).then((url) => { if (alive) setReadable((current) => current.has(item.id) ? current : new Map(current).set(item.id, url)); })
        .catch((error) => console.warn("efeitos: não foi possível ler a mídia", error));
    }
    return () => { alive = false; };
  }, [keyedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Transições: no começo de um clipe com transição, o anterior (colado na mesma trilha) aparece por baixo.
  type Drawn = Layer & { incoming?: ReturnType<typeof transitionLook>; outgoing?: boolean; motion?: TransitionMotion; pixel?: number };
  const drawn: Drawn[] = layers.flatMap((layer): Drawn[] => {
    const effective = effectiveTransition(layer.clip, clips);
    const p = effective ? transitionProgress(layer.clip, effective.transition, playhead) : null;
    const fromItem = effective ? playable(effective.from) : null;
    if (!effective || p === null || !fromItem) return [layer];
    const motion = transitionMotion(effective.transition.type, p);
    const pixels = pixelBlocks(effective.transition.type, p);
    return [{ clip: effective.from, item: fromItem, track: layer.track, outgoing: true, motion: motion.out, pixel: pixels.out },
      { ...layer, incoming: transitionLook(effective.transition.type, p), motion: motion.in, pixel: pixels.in }];
  });

  // Melhorar voz: o som vem da cópia melhorada, num elemento próprio (o vídeo fica mudo).
  const { files: voiceFiles } = useVoices();
  const voiceOf = (clip: TimelineClip) => voiceUrl(voiceFiles, clip, mediaById.get(clip.mediaId));

  // Fontes de som: vídeos (exceto os visíveis, que já tocam no próprio elemento) e áudios.
  const sounds = active.filter((clip) => {
    const item = playable(clip);
    const track = trackById.get(clip.trackId);
    return (!layerIds.has(clip.id) || voiceOf(clip)) && item && item.kind !== "image" && track && audible(track);
  });

  // Bloco do Pixelar em px do preview (mesma fração da largura que a exportação usa); < 2 px = nítido.
  const pixelPx = (fraction: number | undefined) => {
    const block = Math.round((fraction ?? 0) * frame.width);
    return block >= 2 ? block : 0;
  };
  // Mesma ordem da exportação: cor, desfoque, pixelar.
  const filterOf = (clip: TimelineClip, pixel: number | undefined) => [
    isNeutralColor(clip.color) ? "" : `url(#cc-${clip.id})`,
    clip.blur && frame.width ? `url(#bl-${clip.id})` : "",
    pixelPx(pixel) ? `url(#px-${clip.id})` : "",
  ].filter(Boolean).join(" ");
  const fullBox = { x: 0, y: 0, w: frame.width, h: frame.height };
  /** Onde a mídia fica dentro do elemento dela, em px (o desfoque não passa daí). */
  const mediaBox = (layer: Layer) => {
    if (layer.clip.text) return fullBox;
    const size = sizeOf(layer);
    const w = Math.min(1, size.w) * frame.width, h = Math.min(1, size.h) * frame.height;
    // Esticado: o elemento já tem o tamanho da mídia.
    return isStretched(layer.clip) ? { x: 0, y: 0, w, h } : { x: (frame.width - w) / 2, y: (frame.height - h) / 2, w, h };
  };

  // Cortina e círculo: recorte em coordenadas do quadro (raio do círculo em px da meia-diagonal).
  const transitionMask = (look: ReturnType<typeof transitionLook>): CSSProperties => {
    if (look.clipPath) return { clipPath: look.clipPath };
    if (!look.circle) return {};
    const radius = Math.max(0, look.circle.radius * Math.hypot(frame.width, frame.height) / 2);
    if (look.circle.open) return { clipPath: `circle(${radius.toFixed(1)}px at 50% 50%)` };
    const mask = `radial-gradient(circle at 50% 50%, transparent ${radius.toFixed(1)}px, #000 ${(radius + 0.5).toFixed(1)}px)`;
    return { maskImage: mask, WebkitMaskImage: mask };
  };
  const sizeOf = (layer: Layer) => layer.clip.text ? textBoxFraction(layer.clip.text, frame.width || 1000, frame.height || 1000 / frameAspect) : contentSize(layer.clip.fit ?? DEFAULT_FIT, aspects.has(layer.item.id) ? croppedAspect(aspects.get(layer.item.id)!, layer.clip.crop) : null, frameAspect);
  const selectedLayer = layers.find((layer) => layer.clip.id === selectedClipId) ?? null;
  const corners = selectedLayer && frame.width ? placedCorners(sizeOf(selectedLayer), placementOf(selectedLayer.clip), frame) : null;
  const editable = Boolean(selectedLayer && !selectedLayer.track.locked);
  /** Com um clipe selecionado e pausado, o quadro deixa ver (esmaecido) o que passa da borda. */
  const editing = Boolean(selectedLayer) && !playing && frame.width > 0;
  useEffect(() => {
    surfaceRef.current?.parentElement?.classList.toggle("editing", editing);
  }, [editing]);
  // Bolinha de girar: acima do meio da borda de cima, na direção "para cima" da mídia.
  const rotateHandle = corners ? (() => {
    const top = { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 };
    const bottom = { x: (corners[3].x + corners[2].x) / 2, y: (corners[3].y + corners[2].y) / 2 };
    const length = Math.hypot(top.x - bottom.x, top.y - bottom.y) || 1;
    const out = { x: top.x + (top.x - bottom.x) / length * ROTATE_OFFSET, y: top.y + (top.y - bottom.y) / length * ROTATE_OFFSET };
    const inside = (p: { x: number; y: number }) => p.x >= stage.left + HANDLE_RADIUS && p.y >= stage.top + HANDLE_RADIUS
      && p.x <= stage.right - HANDLE_RADIUS && p.y <= stage.bottom - HANDLE_RADIUS;
    // Sem espaço fora do palco: a bolinha vai para dentro da mídia, para não sumir.
    const handle = inside(out) ? out : { x: top.x - (top.x - bottom.x) / length * ROTATE_OFFSET, y: top.y - (top.y - bottom.y) / length * ROTATE_OFFSET };
    return { ...handle, top };
  })() : null;

  // Pontos sempre em px a partir do canto do quadro (a superfície pode ser maior que ele).
  const pointOf = (event: ReactPointerEvent) => {
    const canvas = surfaceRef.current!.parentElement!;
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left - canvas.clientLeft, y: event.clientY - rect.top - canvas.clientTop };
  };
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= HANDLE_RADIUS + 3;
  const hits = (layer: Layer, point: { x: number; y: number }) => hitsPlaced(point, sizeOf(layer), placementOf(layer.clip), frame);

  function handleAt(point: { x: number; y: number }): Drag["mode"] | null {
    if (!editable || !corners || !rotateHandle) return null;
    if (near(point, rotateHandle)) return "rotate";
    if (corners.some((corner) => near(point, corner))) return "scale";
    return null;
  }
  const layerAt = (point: { x: number; y: number }) => [...layers].reverse().find((layer) => hits(layer, point)) ?? null;

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !frame.width) return;
    const point = pointOf(event);
    let mode = handleAt(point);
    let target = mode ? selectedLayer : null;
    if (!target) {
      // A camada de cima sob o cursor (as alças da selecionada já foram vistas acima).
      target = layerAt(point);
      mode = "move";
    }
    if (!target) { onSelectClip(null); return; }
    if (target.clip.id !== selectedClipId) onSelectClip(target.clip.id);
    if (target.track.locked) return;
    const placement = placementOf(target.clip);
    const center = { x: frame.width / 2 + placement.x * frame.width, y: frame.height / 2 + placement.y * frame.height };
    dragRef.current = {
      mode: mode!, clipId: target.clip.id, gesture: `place:${target.clip.id}:${++gestureCount}`, start: point, startPlacement: placement, center,
      startDistance: Math.max(1, Math.hypot(point.x - center.x, point.y - center.y)),
      startAngle: Math.atan2(point.y - center.y, point.x - center.x) * 180 / Math.PI,
    };
    setDragging(mode);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!frame.width) return;
    const point = pointOf(event);
    const drag = dragRef.current;
    if (!drag) {
      const mode = handleAt(point);
      setCursor(mode === "rotate" ? "grab" : mode === "scale" ? "nwse-resize" : layerAt(point) ? "move" : "default");
      return;
    }
    const from = drag.startPlacement;
    let next: ClipPlacement;
    if (drag.mode === "move") {
      const moved = { ...from, x: from.x + (point.x - drag.start.x) / frame.width, y: from.y + (point.y - drag.start.y) / frame.height };
      const layer = layers.find((entry) => entry.clip.id === drag.clipId);
      if (guides.objects && layer) {
        // Ímã nos meios e bordas da tela e dos outros objetos (6 px na tela), mostrando as linhas.
        const others = layers.filter((entry) => entry.clip.id !== drag.clipId).map((entry) => placedBox(sizeOf(entry), placementOf(entry.clip), frame));
        const targetsX = [0, frame.width / 2, frame.width, ...others.flatMap((b) => [b.left, (b.left + b.right) / 2, b.right])];
        const targetsY = [0, frame.height / 2, frame.height, ...others.flatMap((b) => [b.top, (b.top + b.bottom) / 2, b.bottom])];
        const snap = snapBox(placedBox(sizeOf(layer), moved, frame), targetsX, targetsY, 6);
        next = { ...moved, x: moved.x + snap.dx / frame.width, y: moved.y + snap.dy / frame.height };
        setSnapLines(snap.linesX.length || snap.linesY.length ? { x: snap.linesX, y: snap.linesY } : null);
      } else {
        // Ímã só no centro do quadro (6 px na tela).
        next = { ...moved, x: snapValue(moved.x, [0], 6 / frame.width), y: snapValue(moved.y, [0], 6 / frame.height) };
      }
    } else if (drag.mode === "scale") {
      const ratio = Math.hypot(point.x - drag.center.x, point.y - drag.center.y) / drag.startDistance;
      next = { ...from, scale: snapValue(from.scale * ratio, [1], 0.02) };
    } else {
      const angle = Math.atan2(point.y - drag.center.y, point.x - drag.center.x) * 180 / Math.PI;
      next = { ...from, rotation: snapRotation(from.rotation + angle - drag.startAngle, event.shiftKey) };
    }
    onPlacement(drag.clipId, cleanPlacement(next), drag.gesture);
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    setSnapLines(null);
    setDragging(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return <>
    {/* Correção de cor: um filtro SVG por clipe (contraste por canal + matriz), igual à exportação. */}
    <svg className="color-filters" width="0" height="0" aria-hidden="true">
      {/* Pixelar: um ponto por bloco, espalhado pelo bloco todo (mesmo bloco da exportação, em fração da largura). */}
      {drawn.map(({ clip, pixel }) => {
        const block = pixelPx(pixel);
        if (!block) return null;
        const dot = Math.max(1, Math.floor(block / 2));
        return <filter key={`px-${clip.id}`} id={`px-${clip.id}`} x="0" y="0" width="100%" height="100%">
          <feFlood x={dot} y={dot} width="1" height="1" floodColor="#000" />
          <feComposite width={block} height={block} />
          <feTile result="grid" />
          <feComposite in="SourceGraphic" in2="grid" operator="in" />
          <feMorphology operator="dilate" radius={dot} />
        </filter>;
      })}
      {frame.width > 0 && drawn.map((layer) => <Fragment key={`bl-${layer.clip.id}`}>
        {layer.clip.blur && <BlurFilter id={`bl-${layer.clip.id}`} sigma={blurSigma(layer.clip.blur, frame.width, frame.height)} box={mediaBox(layer)} />}
        {layer.clip.backdrop && !layer.clip.text && (() => {
          // Em px do canvas pequeno do fundo.
          const { width: w, height: h } = backdropSize(layer.clip.backdrop, frame);
          return <BlurFilter id={`bd-${layer.clip.id}`} sigma={blurSigma(layer.clip.backdrop, w, h)} box={{ x: 0, y: 0, w, h }} />;
        })()}
      </Fragment>)}
      {drawn.filter(({ clip }) => !isNeutralColor(clip.color)).map(({ clip }) => {
        const c = contrastFactor(clip.color!);
        const func = { type: "linear", slope: c, intercept: 0.5 * (1 - c) } as const;
        return <filter key={clip.id} id={`cc-${clip.id}`} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
          <feComponentTransfer><feFuncR {...func} /><feFuncG {...func} /><feFuncB {...func} /></feComponentTransfer>
          <feColorMatrix type="matrix" values={svgMatrixValues(clip.color!)} />
        </filter>;
      })}
    </svg>
    {!layers.length && <div className="preview-empty program-empty">
      <div className="preview-logo"><MonitorPlay size={31} /></div>
      <strong>{clips.length ? "Nada na timeline neste ponto" : "A timeline está vazia"}</strong>
      <span>{clips.length ? "Mova o playhead para um trecho com clipes." : "Adicione clipes para ver a montagem aqui."}</span>
    </div>}
    {drawn.map(({ clip, item, track, incoming, outgoing, motion, pixel }) => {
      // Enquadramento e movimento (Ken Burns) no instante do playhead.
      // A animação de entrada/saída fica por fora do Ken Burns; a posição fica por fora de tudo (na camada).
      const anim = clipAnimationAt(clip, playhead);
      const transform = [motion ? motionTransform(motion) : undefined, animationTransform(anim), frameTransform(clipFrameAt(clip, playhead))].filter(Boolean).join(" ");
      const opacity = anim.opacity * opacityAt(clip, playhead - clip.start) * (incoming ? (incoming.hideIncoming ? 0 : incoming.opacity) : 1);
      // Esticar: o elemento ganha o tamanho certo e a imagem preenche ele inteiro (deforma, como na exportação).
      const stretched = isStretched(clip);
      const backdrop = !clip.text && Boolean(clip.backdrop);
      const box = stretched ? sizeOf({ clip, item, track }) : null;
      const letterbox = clip.crop && !stretched ? sizeOf({ clip, item, track }) : null;
      const style: CSSProperties = { objectFit: stretched ? "fill" : clip.fit === "cover" ? "cover" : "contain", transform: transform || undefined, ...(opacity < 1 && !backdrop ? { opacity } : {}),
        ...(box ? { position: "absolute", width: `${box.w * 100}%`, height: `${box.h * 100}%`, left: `${(1 - box.w) * 50}%`, top: `${(1 - box.h) * 50}%` } : {}),
        ...(cropViewBox(clip.crop) ? { objectViewBox: cropViewBox(clip.crop) } as CSSProperties : {}),
        // Cortado e encaixado: o CSS mostraria a sobra do corte nas faixas vazias do quadro (o desfoque precisa vazar um pouco, então fica sem).
        ...(clip.crop && letterbox && !clip.blur && (letterbox.w < 0.9999 || letterbox.h < 0.9999) ? { clipPath: `inset(${(1 - letterbox.h) * 50}% ${(1 - letterbox.w) * 50}%)` } : {}),
        ...(filterOf(clip, pixel) ? { filter: filterOf(clip, pixel) } : {}) };
      // Texto: o aumento é desenhado direto nas letras (nítido) quando cabe no quadro.
      const placement = placementOf(clip);
      const baked = clip.text && frame.width ? bakedScale(clip.text, largestScale(clip), frame.width, frame.height) : 1;
      const layerPlacement = baked !== 1 ? { ...placement, scale: placement.scale / baked } : placement;
      // Chroma key e LUT: só depois que a cópia legível da mídia estiver pronta (até lá, mostra a original).
      const effects: PixelEffects = { chroma: clip.text ? undefined : clip.chroma, lut: lutOf(clip), lutStrength: clip.lut?.strength };
      const isGif = isGifItem(item);
      const keyedUrl = !isGif && (effects.chroma || effects.lut || matteFor(clip)) ? readable.get(item.id) ?? null : null;
      // Mesclagem: sempre no elemento mais de fora do clipe (só assim ele se mistura com as camadas de baixo).
      const blend = clip.blend ? { mixBlendMode: blendCss(clip.blend) } as CSSProperties : undefined;
      const masked = Boolean(incoming?.clipPath || incoming?.circle);
      const content = <div className="preview-layer" style={{ transform: placementTransform(layerPlacement), ...(masked || backdrop ? {} : blend) }}>
        {clip.text
          ? (frame.width > 0 && <TextCanvas text={clip.text} frame={frame} scale={baked} chars={typedChars(clip.text, playhead - clip.start)} style={style} />)
          : item.kind === "image"
          ? <>
              {isGif
                ? <GifCanvas item={item} elapsed={playhead - clip.start} speed={clipSpeed(clip)} style={style} {...effects} onAspect={(aspect) => rememberAspect(item.id, aspect)} />
                : <img className={keyedUrl ? "hidden-media" : "preview-media"} style={style} src={item.url} alt="" draggable={false}
                onLoad={(event) => { const img = event.currentTarget; if (img.naturalWidth && img.naturalHeight) rememberAspect(item.id, img.naturalWidth / img.naturalHeight); }} />}
              {keyedUrl && <EffectCanvas url={keyedUrl} source={null} {...effects} matte={matteFor(clip)} edge={clip.matte?.edge} style={style} />}
            </>
          : <>
              <SyncedMedia key={keyedUrl ? "keyed" : "plain"} kind="video" url={keyedUrl ?? item.url} clip={clip} playhead={playhead} playing={playing}
                muted={silent || !audible(track) || Boolean(outgoing) || Boolean(voiceOf(clip))} volume={gainOf(clip)} visible={!keyedUrl} style={style}
                onAspect={(aspect) => rememberAspect(item.id, aspect)} onElement={(video) => setSource(runOf(clip), video)} />
              {keyedUrl && <EffectCanvas source={sources.get(runOf(clip)) ?? null} {...effects} matte={matteFor(clip)} edge={clip.matte?.edge} style={style} />}
            </>}
      </div>;
      // O fundo ocupa o quadro e só acompanha a transição; a transparência vale para o conjunto (fundo + mídia).
      const layer = backdrop ? <WithBackdrop clip={clip} blend={masked ? undefined : blend} size={backdropSize(clip.backdrop!, frame)} opacity={opacity} style={{
        transform: motion ? motionTransform(motion) : undefined, filter: pixelPx(pixel) ? `url(#px-${clip.id})` : undefined,
      }}>{content}</WithBackdrop> : content;
      // Cortina: recorta o clipe novo no quadro (fora da posição dele); Escurecer: véu preto por cima.
      return <Fragment key={runOf(clip)}>
        {masked ? <div className="preview-transition-clip" style={{ ...transitionMask(incoming!), ...blend }}>{layer}</div> : layer}
        {incoming && incoming.veil > 0 && <div className="preview-transition-veil" style={{ opacity: incoming.veil }} />}
      </Fragment>;
    })}
    {sounds.map((clip) => {
      const item = playable(clip)!;
      const improved = voiceOf(clip);
      return <SyncedMedia key={improved ? `${runOf(clip)}|${improved}` : runOf(clip)} kind={improved || item.kind === "audio" ? "audio" : "video"} url={improved ?? item.url} clip={clip}
        playhead={playhead} playing={playing} muted={Boolean(silent)} volume={gainOf(clip)} visible={false} />;
    })}
    {/* Editando: o que passa do quadro aparece esmaecido em volta (a máscara escurece o palco). */}
    {editing && <div className="frame-mask" />}
    <div ref={surfaceRef} className="preview-surface"
      style={{
        cursor: dragging === "rotate" ? "grabbing" : dragging === "move" ? "move" : cursor,
        ...(editing ? { left: stage.left, top: stage.top, width: stage.right - stage.left, height: stage.bottom - stage.top } : {}),
      }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} />
    {frame.width > 0 && (guides.grid || guides.center || guides.safe || (guides.objects && corners) || snapLines) && <svg className="preview-guides" width={frame.width} height={frame.height} aria-hidden="true">
      {guides.safe && <>
        <rect className="safe" x={frame.width * 0.05} y={frame.height * 0.05} width={frame.width * 0.9} height={frame.height * 0.9} />
        <rect className="safe inner" x={frame.width * 0.1} y={frame.height * 0.1} width={frame.width * 0.8} height={frame.height * 0.8} />
      </>}
      {guides.grid && [1, 2].map((i) => <Fragment key={i}>
        <line className="grid" x1={frame.width * i / 3} y1={0} x2={frame.width * i / 3} y2={frame.height} />
        <line className="grid" x1={0} y1={frame.height * i / 3} x2={frame.width} y2={frame.height * i / 3} />
      </Fragment>)}
      {guides.center && <>
        <line className="center" x1={frame.width / 2} y1={0} x2={frame.width / 2} y2={frame.height} />
        <line className="center" x1={0} y1={frame.height / 2} x2={frame.width} y2={frame.height / 2} />
      </>}
      {guides.objects && corners && !snapLines && (() => {
        const cx = corners.reduce((sum, c) => sum + c.x, 0) / 4, cy = corners.reduce((sum, c) => sum + c.y, 0) / 4;
        return <>
          <line className="object" x1={cx} y1={0} x2={cx} y2={frame.height} />
          <line className="object" x1={0} y1={cy} x2={frame.width} y2={cy} />
        </>;
      })()}
      {snapLines?.x.map((x) => <line key={`sx${x}`} className="snap" x1={x} y1={0} x2={x} y2={frame.height} />)}
      {snapLines?.y.map((y) => <line key={`sy${y}`} className="snap" x1={0} y1={y} x2={frame.width} y2={y} />)}
    </svg>}
    {corners && rotateHandle && <svg className={`placement-box ${editable ? "" : "locked"}`} width={frame.width} height={frame.height}>
      <polygon points={corners.map((corner) => `${corner.x},${corner.y}`).join(" ")} />
      {editable && <>
        <line x1={rotateHandle.top.x} y1={rotateHandle.top.y} x2={rotateHandle.x} y2={rotateHandle.y} />
        <circle className="rotate" cx={rotateHandle.x} cy={rotateHandle.y} r={HANDLE_RADIUS - 2} />
        {corners.map((corner, index) => <rect key={index} x={corner.x - 5} y={corner.y - 5} width={10} height={10} rx={2} />)}
      </>}
    </svg>}
  </>;
}
