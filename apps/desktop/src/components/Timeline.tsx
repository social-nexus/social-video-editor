import VoiceControl from "./VoiceControl";
import { textLabel } from "../lib/text";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { effectiveAnimations } from "../lib/animations";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import ClipThumbs, { THUMB_MIN_HEIGHT } from "./ClipThumbs";
import {
  AudioLines, Bookmark, ChevronDown, Copy, Eye, EyeOff, Film, Lock, LockOpen, Magnet, Maximize2, Plus, Redo2, Scissors, Spline,
  Crop as CropIcon, Group, Mic, SquareSplitHorizontal, Unlink, Trash2, Type, Undo2, Ungroup, Volume2, VolumeX, X, ZoomIn, ZoomOut,
} from "lucide-react";
import type { Marker, Caption, ClipAudio, ClipGeometry, MediaItem, TimelineClip, VoiceLevel, Track, TrackKind } from "../types";
import { formatSeconds, formatTimecode, parseSeconds, roundTime } from "../lib/time";
import {
  applyClipDrag, clampClipDuration, clipEnd, clipSpeed, maxClipDuration, nearestSnap, rippleFollowers, rippleTrim, rulerStep, snapTargetsFor, sourceDurationOf,
  type DragMode, SPEED_OPTIONS,
} from "../lib/timeline";
import { freeBounds, trackKindFor, trackLabel , DEFAULT_TRACK_HEIGHT, TRACK_HEIGHT_PRESETS, trackHeight } from "../lib/tracks";
import { activeGroups, expandGroups, groupTrackOffset, rangeSelection, shiftGroup, toggleGroup } from "../lib/selection";
import { clipVolume, effectiveFades, formatPercent, trackVolume } from "../lib/audio";
import { setChannel, volumeKeysAt } from "../lib/keyframes";
import { KeyButton, KeyMarks, timeInClip, type EditClip } from "./KeyframeFields";
import MarkerBar from "./MarkerBar";
import ClipWaveform from "./ClipWaveform";
import CaptionLane, { CaptionEditBar } from "./CaptionLane";
import { previousAdjacent, TRANSITION_TYPES } from "../lib/transitions";
import { MEDIA_DRAG_EVENT, setDropResolver, type DragPayload, type DragState as MediaDragState, type DropSpot } from "../lib/dragMedia";

const TRACK_LABEL_PX = 104;
/** Distância, no conteúdo rolável, entre a borda esquerda e o instante 0 (padding + cabeçalho da trilha). */
const LANE_X = 12 + TRACK_LABEL_PX;
const NARROW_CLIP_PX = 48;
const SNAP_PX = 8;
const DRAG_START_PX = 3;
const MIN_PPS = 8;
const MAX_PPS = 400;
export const DEFAULT_PPS = 42;

type DragState = {
  clipId: string;
  mode: DragMode;
  startX: number;
  moved: boolean;
  original: ClipGeometry;
  speed: number;
  preview: ClipGeometry;
  /** Trilha onde o clipe está sendo arrastado (muda ao mover para cima/baixo). */
  trackId: string;
  trackKind: TrackKind;
  sourceDuration: number | null;
  snapTargets: number[];
  minStart: number;
  maxEnd: number;
  /** Edição em cascata: os clipes seguintes da trilha andam `shift` segundos junto com o aparo. */
  ripple: boolean;
  followers: Set<string>;
  shift: number;
  /** Vários clipes arrastados juntos: como estavam (vazio = um só) e onde estão agora. */
  group: TimelineClip[];
  groupNow: Map<string, TimelineClip>;
};

/** Cores da faixa que marca os clipes de um mesmo grupo (longe do rosa da seleção). */
const GROUP_COLORS = ["#22d3ee", "#a3e635", "#facc15", "#60a5fa", "#34d399", "#c4b5fd"];

/** Retângulo de seleção, em px do conteúdo da timeline. `base` = seleção que já havia (Ctrl/Shift). */
type Marquee = { x0: number; y0: number; x1: number; y1: number; startX: number; startY: number; base: string[]; active: boolean; time: number | null };

export type TrackFlag = "hidden" | "muted" | "locked" | "solo";

type Props = {
  media: MediaItem[];
  tracks: Track[];
  clips: TimelineClip[];
  selectedIds: string[];
  markers: Marker[];
  selectedMarkerId: string | null;
  onAddMarker: () => void;
  /** Seleciona o marcador e leva o playhead até ele. */
  onSelectMarker: (marker: Marker) => void;
  onUpdateMarker: (id: string, change: Partial<Marker>, mergeKey?: string) => void;
  onRemoveMarker: (id: string) => void;
  onSelectClips: (ids: string[]) => void;
  /** Fim de um arraste com vários clipes (já com tempo e trilha novos). */
  onMoveClips: (moved: TimelineClip[]) => void;
  onRemoveSelected: () => void;
  onCopy: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onNudge: (delta: number) => void;
  playhead: number;
  ratio: string;
  canAddClip: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSplit: () => void;
  onDuplicate: () => void;
  onRatioChange: (ratio: string) => void;
  onAddClip: () => void;
  onSelectClip: (clip: TimelineClip | null) => void;
  onUpdateClip: (clipId: string, change: Partial<ClipGeometry>) => void;
  /** Fim de um arraste "mover": nova posição e (talvez) nova trilha. Sobrescreve o que estiver embaixo. */
  onMoveClip: (clipId: string, geometry: ClipGeometry, trackId: string) => void;
  onRemoveClip: (clipId: string) => void;
  captions: Caption[];
  selectedCaptionId: string | null;
  captionsVisible: boolean;
  onSelectCaption: (id: string | null) => void;
  onUpdateCaption: (id: string, change: Partial<Caption>) => void;
  onResetCaptionPosition?: (id: string) => void;
  onAddCaption: (at: number) => void;
  onRemoveCaption: (id: string) => void;
  onToggleCaptions: () => void;
  onUpdateClipAudio: (clipId: string, change: ClipAudio) => void;
  /** Muda o clipe no instante do playhead (keyframes de volume) ou move os keyframes dele. */
  onEditClip: EditClip;
  onOpenVolumeCurve: () => void;
  /** Velocidade do clipe (vídeos e GIFs). */
  onSetClipSpeed: (clipId: string, speed: number) => void;
  /** Abre o editor de corte do clipe. */
  onOpenCrop: (clipId: string) => void;
  /** Separa o som do vídeo num clipe de áudio. */
  onDetachAudio: (clipId: string) => void;
  /** Abre o corte automático de silêncio. */
  onCutSilence: (clipId: string) => void;
  /** Melhorar voz: força, ou null para desligar. */
  onSetVoice: (clipIds: string[], level: VoiceLevel | null) => void;
  onSetTrackVolume: (trackId: string, volume: number) => void;
  onPlayheadChange: (seconds: number) => void;
  onNotice: (message: string) => void;
  onAddTrack: (kind: TrackKind) => void;
  onRemoveTrack: (trackId: string) => void;
  onToggleTrack: (trackId: string, flag: TrackFlag) => void;
  /** Edição em cascata ligada (aparar e remover sem deixar buraco). */
  ripple: boolean;
  onToggleRipple: () => void;
  /** Abre o painel de gravar narração. */
  onRecord: () => void;
  /** Altura de uma trilha (null = todas); `gesture` junta o arraste num só passo de desfazer. */
  onSetTrackHeight: (trackId: string | null, height: number, gesture?: string) => void;
  /** Fim de um aparo em cascata: nova geometria do clipe e quanto os seguintes andam. */
  onRippleTrim: (clipId: string, geometry: ClipGeometry, shift: number, fromStart: boolean) => void;
  /** Adiciona a transição padrão no corte antes deste clipe (e o seleciona). */
  onAddTransition: (clipId: string) => void;
  /** Mídia arrastada e solta numa trilha (ou numa trilha nova do tipo dado), no instante `start`. */
  onDropMedia: (mediaId: string, target: string | TrackKind, start: number) => void;
};

/** Onde a mídia arrastada da biblioteca vai entrar (prévia na timeline). */
type MediaDrop = { target: string | TrackKind; start: number; duration: number; name: string };

export default function Timeline(props: Props) {
  const { media, tracks, clips, selectedIds, playhead, ratio, canAddClip } = props;
  const selectedClipId = selectedIds.length === 1 ? selectedIds[0] : null;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const groups = useMemo(() => activeGroups(clips), [clips]);
  const groupColors = useMemo(() => new Map([...groups].map((group, index) => [group, GROUP_COLORS[index % GROUP_COLORS.length]])), [groups]);
  const selectedGroups = new Set(clips.filter((clip) => selectedSet.has(clip.id)).map((clip) => clip.group && groups.has(clip.group) ? clip.group : null));
  /** Clipe de um grupo escolhido sozinho (duplo clique): dá para ajustar e arrastar só ele. */
  const soloRef = useRef<string | null>(null);
  const lastPressRef = useRef<{ clipId: string; x: number; y: number; at: number } | null>(null);
  const swallowClickRef = useRef(false);
  const [markerDrag, setMarkerDrag] = useState<{ id: string; time: number } | null>(null);
  const markerTimes = props.markers.map((marker) => marker.time);
  const tracksRef = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const marqueeRef = useRef<Marquee | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pps, setPps] = useState(DEFAULT_PPS);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const zoomAnchorRef = useRef<{ time: number; offsetX: number } | null>(null);
  const [durationDraft, setDurationDraft] = useState("");
  const [fadeInDraft, setFadeInDraft] = useState("");
  const [fadeOutDraft, setFadeOutDraft] = useState("");
  const [viewportWidth, setViewportWidth] = useState(800);
  const [mediaDragging, setMediaDragging] = useState(false);
  const [mediaDrop, setMediaDrop] = useState<MediaDrop | null>(null);
  const [mediaDropInfo, setMediaDropInfo] = useState<string | null>(null);


  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => setViewportWidth(scroller.clientWidth));
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  // Sempre a versão mais recente das props, para os listeners globais de arraste.
  const propsRef = useRef(props);
  propsRef.current = props;

  const mediaById = useMemo(() => new Map(media.map((item) => [item.id, item])), [media]);
  const trackById = useMemo(() => new Map(tracks.map((track) => [track.id, track])), [tracks]);
  // V2 fica acima de V1 (a de cima aparece por cima no preview); áudio vem depois.
  const orderedTracks = useMemo(() => [
    ...tracks.filter((track) => track.kind === "video").reverse(),
    ...tracks.filter((track) => track.kind === "audio"),
  ], [tracks]);

  const geometryOf = (clip: TimelineClip): ClipGeometry => drag?.groupNow.get(clip.id) ?? (drag?.clipId === clip.id ? drag.preview
    : drag?.ripple && drag.followers.has(clip.id) ? { ...clip, start: Math.max(0, clip.start + drag.shift) } : clip);
  const trackOf = (clip: TimelineClip) => drag?.groupNow.get(clip.id)?.trackId ?? (drag?.clipId === clip.id ? drag.trackId : clip.trackId);

  const selectedClip = clips.find((clip) => clip.id === selectedClipId) ?? null;
  const selectedMedia = selectedClip ? mediaById.get(selectedClip.mediaId) ?? null : null;
  /** Altura comum a todas as trilhas ("" = cada uma de um jeito). */
  const allHeightPreset = (() => {
    const heights = new Set(tracks.map(trackHeight));
    if (heights.size !== 1) return "";
    const only = [...heights][0];
    return TRACK_HEIGHT_PRESETS.find((preset) => preset.height === only)?.id ?? "";
  })();
  const selectedSource = sourceDurationOf(selectedMedia);
  const selectedLocked = selectedClip ? Boolean(trackById.get(selectedClip.trackId)?.locked) : false;

  const totalDuration = Math.max(
    clips.reduce((max, clip) => Math.max(max, clipEnd(geometryOf(clip))), 0),
    props.captions.reduce((max, caption) => Math.max(max, caption.end), 0),
  );
  const selectedMarker = props.markers.find((marker) => marker.id === props.selectedMarkerId) ?? null;
  const selectedCaption = props.captions.find((caption) => caption.id === props.selectedCaptionId) ?? null;
  // A faixa ocupa pelo menos a área visível; cresce com o conteúdo (+4 s de folga).
  const laneWidth = Math.max(viewportWidth - LANE_X - 12, (Math.max(totalDuration, playhead, ...markerTimes) + 4) * pps);
  const step = rulerStep(pps);
  const stepPx = step * pps;
  const tickCount = Math.floor(laneWidth / stepPx) + 1;
  const laneBackground = `repeating-linear-gradient(90deg, transparent 0, transparent ${stepPx - 1}px, #25252e ${stepPx - 1}px, #25252e ${stepPx}px)`;

  useEffect(() => {
    setDurationDraft(selectedClip ? formatSeconds(selectedClip.duration) : "");
  }, [selectedClip?.id, selectedClip?.duration]);

  useEffect(() => {
    setFadeInDraft(selectedClip ? formatSeconds(selectedClip.fadeIn ?? 0) : "");
    setFadeOutDraft(selectedClip ? formatSeconds(selectedClip.fadeOut ?? 0) : "");
  }, [selectedClip?.id, selectedClip?.fadeIn, selectedClip?.fadeOut]);

  /** Num grupo, o clipe cujo som decide os cortes: um áudio que se ouve, senão um vídeo. */
  const groupSound = selectedGroups.size === 1 && !selectedGroups.has(null)
    ? clips.filter((clip) => selectedSet.has(clip.id) && !trackById.get(clip.trackId)?.locked && ["audio", "video"].includes(mediaById.get(clip.mediaId)?.kind ?? ""))
      .sort((a, b) => soundRank(a) - soundRank(b))[0] : undefined;
  function soundRank(clip: TimelineClip) { return (clipVolume(clip) === 0 ? 2 : 0) + (mediaById.get(clip.mediaId)?.kind === "audio" ? 0 : 1); }
  const silenceButton = (clipId: string) => <button className="button secondary compact" title="Achar as pausas sem fala e tirar da timeline, com prévia" onClick={() => props.onCutSilence(clipId)}><Scissors size={12} /> Cortar silêncio…</button>;

  /** Selecionados que se ouvem (vídeo mudo por ter o som separado fica de fora). */
  const voiceClips = clips.filter((clip) => selectedSet.has(clip.id) && !clip.text && clipVolume(clip) > 0 && !trackById.get(clip.trackId)?.locked
    && ["audio", "video"].includes(mediaById.get(clip.mediaId)?.kind ?? ""));

  const selectedHasSound = Boolean(selectedMedia && selectedMedia.kind !== "image");
  const volumeKeyed = Boolean(selectedClip?.keys?.volume);
  /** Volume do clipe selecionado no instante do playhead. */
  const volumeNow = selectedClip ? clipVolume(selectedClip) * volumeKeysAt(selectedClip, playhead - selectedClip.start) : 1;
  function setVolumeNow(volume: number) {
    if (!selectedClip) return;
    if (!volumeKeyed) { props.onUpdateClipAudio(selectedClip.id, { volume }); return; }
    props.onEditClip(selectedClip.id, (clip, t) => {
      const next = setChannel(clip, "volume", t, [volume]);
      // Mexer no volume tira o mudo.
      if (next.volume === 0) delete next.volume;
      return next;
    }, `volume-key:${selectedClip.id}:${playhead.toFixed(2)}`);
  }

  function commitFade(which: "fadeIn" | "fadeOut") {
    if (!selectedClip) return;
    const draft = which === "fadeIn" ? fadeInDraft : fadeOutDraft;
    const value = draft.trim() === "" ? 0 : parseSeconds(draft);
    const reset = () => (which === "fadeIn" ? setFadeInDraft : setFadeOutDraft)(formatSeconds(selectedClip[which] ?? 0));
    if (!Number.isFinite(value) || value < 0) { reset(); props.onNotice("Digite o fade em segundos, por exemplo 0,5."); return; }
    props.onUpdateClipAudio(selectedClip.id, { [which]: value });
    const other = (which === "fadeIn" ? selectedClip.fadeOut : selectedClip.fadeIn) ?? 0;
    if (value > selectedClip.duration - other + 1e-6) props.onNotice("O fade foi limitado ao espaço livre do clipe.");
  }

  // ---- Arrastar / aparar clipes -------------------------------------------------
  function beginDrag(event: ReactPointerEvent, clip: TimelineClip, mode: DragMode) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    if (mode === "move" && (event.ctrlKey || event.metaKey)) { props.onSelectClips(toggleGroup(selectedIds, clip.id, clips)); return; }
    if (mode === "move" && event.shiftKey) {
      const anchor = clips.find((entry) => entry.id === selectedIds[selectedIds.length - 1]);
      const unlocked = clips.filter((entry) => !trackById.get(entry.trackId)?.locked);
      props.onSelectClips(expandGroups(anchor ? rangeSelection(anchor, clip, unlocked, orderedTracks.map((entry) => entry.id)) : [clip.id], clips));
      return;
    }
    // Clicar num clipe que já faz parte da seleção não a desfaz: dá para arrastar todos (um clique simples escolhe só ele, ao soltar).
    // Clipe agrupado leva o grupo todo; aparar vale só para ele.
    if (mode === "move") lastPressRef.current = { clipId: clip.id, x: event.clientX, y: event.clientY, at: event.timeStamp };
    const solo = soloRef.current === clip.id && selectedClipId === clip.id;
    if (!solo) soloRef.current = null;
    const chosen = mode !== "move" || solo ? [clip.id] : selectedIds.length > 1 && selectedSet.has(clip.id) ? selectedIds : expandGroups([clip.id], clips);
    const chosenSet = new Set(chosen);
    const group = chosen.length > 1 ? clips.filter((entry) => chosenSet.has(entry.id) && !trackById.get(entry.trackId)?.locked) : [];
    if (chosen.length === 1) props.onSelectClip(clip);
    else if (chosen !== selectedIds) props.onSelectClips(chosen);
    const track = trackById.get(clip.trackId);
    if (track?.locked) { props.onNotice("Esta trilha está travada. Destrave para editar."); return; }
    const original: ClipGeometry = { start: clip.start, duration: clip.duration, inPoint: clip.inPoint };
    const bounds = freeBounds(clip, clips);
    const ripple = props.ripple && mode !== "move";
    const followers = new Set(ripple ? rippleFollowers(clip, clips).map((other) => other.id) : []);
    const state: DragState = {
      ripple, followers, shift: 0, group, groupNow: new Map(),
      clipId: clip.id, mode, startX: event.clientX, moved: false, original, preview: original,
      trackId: clip.trackId, trackKind: track?.kind ?? trackKindFor(mediaById.get(clip.mediaId)?.kind ?? "video"),
      sourceDuration: sourceDurationOf(mediaById.get(clip.mediaId)),
      // Em cascata, os seguintes andam junto: não servem de ímã.
      snapTargets: snapTargetsFor(clip.id, ripple ? clips.filter((other) => !followers.has(other.id)) : group.length ? clips.filter((other) => !chosenSet.has(other.id)) : clips, playhead).concat(markerTimes),
      minStart: bounds.minStart, maxEnd: bounds.maxEnd, speed: clipSpeed(clip),
    };
    dragRef.current = state;
    setDrag(state);
  }

  /**
   * Duplo clique num clipe agrupado escolhe só ele. Contado aqui, e não pelo onDoubleClick: o primeiro clique abre a barra
   * da seleção, que empurra as trilhas para baixo e tira o clipe de baixo do ponteiro.
   */
  function catchDoublePress(event: ReactPointerEvent) {
    swallowClickRef.current = false;
    const last = lastPressRef.current;
    lastPressRef.current = null;
    if (!last || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.timeStamp - last.at > 400 || Math.hypot(event.clientX - last.x, event.clientY - last.y) > 5) return;
    const clip = clips.find((entry) => entry.id === last.clipId);
    if (!clip?.group || !groups.has(clip.group)) return;
    event.stopPropagation();
    event.preventDefault();
    swallowClickRef.current = true;
    soloRef.current = clip.id;
    props.onSelectClip(clip);
  }

  /** Trilha compatível e destravada sob o ponteiro (para mover clipes entre trilhas). */
  function trackUnderPointer(event: PointerEvent, kind: TrackKind) {
    const lane = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-track-id]");
    const track = lane ? propsRef.current.tracks.find((entry) => entry.id === lane.dataset.trackId) : undefined;
    return track && track.kind === kind && !track.locked ? track.id : null;
  }

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const dx = event.clientX - current.startX;
      const trackId = current.mode === "move" ? trackUnderPointer(event, current.trackKind) ?? current.trackId : current.trackId;
      if (!current.moved && Math.abs(dx) < DRAG_START_PX && trackId === current.trackId) return;
      // Segurar Alt desliga o snap.
      const snapThreshold = event.altKey ? 0 : SNAP_PX / pps;
      if (current.ripple && current.mode !== "move") {
        const result = rippleTrim(current.mode, current.original, dx / pps,
          { sourceDuration: current.sourceDuration, snapTargets: current.snapTargets, snapThreshold, speed: current.speed });
        dragRef.current = { ...current, moved: true, preview: result.geometry, shift: result.shift, trackId };
        setDrag(dragRef.current);
        return;
      }
      const preview = applyClipDrag(current.mode, current.original, dx / pps, {
        sourceDuration: current.sourceDuration, snapTargets: current.snapTargets, snapThreshold,
        minStart: current.minStart, maxEnd: current.maxEnd, speed: current.speed,
      });
      if (current.group.length) {
        const all = propsRef.current.tracks, sameKind = all.filter((entry) => entry.kind === current.trackKind);
        const from = sameKind.findIndex((entry) => entry.id === current.group.find((entry) => entry.id === current.clipId)!.trackId);
        const offset = groupTrackOffset(current.group, all, current.trackKind, sameKind.findIndex((entry) => entry.id === trackId) - from);
        const moved = shiftGroup(current.group, all, preview.start - current.original.start, current.trackKind, offset);
        const own = moved.find((entry) => entry.id === current.clipId)!;
        dragRef.current = { ...current, moved: true, preview: own, trackId: own.trackId, groupNow: new Map(moved.map((entry) => [entry.id, entry])) };
      } else dragRef.current = { ...current, moved: true, preview, trackId };
      setDrag(dragRef.current);
    };
    const finish = (commit: boolean) => {
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (commit && current && !current.moved && current.group.length) {
        propsRef.current.onSelectClips(expandGroups([current.clipId], propsRef.current.clips));
      }
      if (!commit || !current?.moved) return;
      if (current.group.length) propsRef.current.onMoveClips([...current.groupNow.values()]);
      else if (current.mode === "move") propsRef.current.onMoveClip(current.clipId, current.preview, current.trackId);
      else if (current.ripple) propsRef.current.onRippleTrim(current.clipId, current.preview, current.shift, current.mode === "trim-start");
      else propsRef.current.onUpdateClip(current.clipId, current.preview);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") finish(false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [dragging, pps]);

  // ---- Mídia arrastada até a timeline (biblioteca ou arquivos do computador) ------
  /** Ponto da tela → trilha + instante (com ímã), ou o motivo de não aceitar. */
  function spotAt(x: number, y: number, payload: DragPayload): { spot: DropSpot | null; info: string } {
    const lane = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-track-id], [data-new-track]");
    if (!lane) return { spot: null, info: "Arraste até uma trilha e solte no ponto que quiser" };
    const target = (lane.dataset.trackId ?? lane.dataset.newTrack) as string;
    const track = lane.dataset.trackId ? trackById.get(lane.dataset.trackId) : undefined;
    const targetKind = track ? track.kind : target as TrackKind;
    if (targetKind !== payload.kind) return { spot: null, info: payload.kind === "audio" ? "Áudio vai numa trilha de áudio (A)" : "Imagem e vídeo vão numa trilha de vídeo (V)" };
    if (track?.locked) return { spot: null, info: "Trilha travada" };
    const raw = Math.max(0, (x - lane.getBoundingClientRect().left) / pps);
    // Ímã: o começo ou o fim encosta em bordas de clipes, no playhead ou no 0.
    const targets = snapTargetsFor("", clips, playhead).concat(markerTimes);
    const threshold = SNAP_PX / pps;
    const snapStart = nearestSnap(raw, targets, threshold);
    const snapEnd = nearestSnap(raw + payload.duration, targets, threshold);
    const start = roundTime(Math.max(0, snapStart ?? (snapEnd !== null ? snapEnd - payload.duration : raw)));
    return { spot: { target, start }, info: `Solte para colocar “${payload.name}” em ${formatTimecode(start)}${track ? "" : " numa trilha nova"} · o que estiver embaixo é sobrescrito` };
  }
  const spotRef = useRef(spotAt);
  spotRef.current = spotAt;

  useEffect(() => {
    setDropResolver((x, y, payload) => spotRef.current(x, y, payload).spot);
    const sync = (event: Event) => {
      const drag = (event as CustomEvent<MediaDragState>).detail;
      setMediaDragging(Boolean(drag));
      if (!drag) { setMediaDrop(null); setMediaDropInfo(null); return; }
      const { spot, info } = spotRef.current(drag.x, drag.y, drag.payload);
      setMediaDrop(spot ? { ...spot, duration: drag.payload.duration, name: drag.payload.name } : null);
      setMediaDropInfo(info);
    };
    window.addEventListener(MEDIA_DRAG_EVENT, sync);
    return () => { window.removeEventListener(MEDIA_DRAG_EVENT, sync); setDropResolver(null); };
  }, []);

  const mediaGhost = (target: string | TrackKind) => mediaDrop && mediaDrop.target === target
    ? <div className="media-drop-ghost" style={{ left: mediaDrop.start * pps, width: Math.max(4, mediaDrop.duration * pps) }}>{mediaDrop.name}</div> : null;

  const newTrackDrop = (kind: TrackKind) => mediaDragging && <div className="track-row new-track-drop">
    <div className={`track-label ${kind} new-track-head`}><b>+ {kind === "video" ? "V" : "A"}</b></div>
    <div className={`track-lane ${kind === "audio" ? "audio-lane" : ""} ${mediaDrop?.target === kind ? "drop-target" : ""}`} style={{ width: laneWidth }}
      data-new-track={kind}>
      {mediaGhost(kind) ?? <span className="new-track-hint">Solte aqui para criar uma trilha de {kind === "video" ? "vídeo" : "áudio"} nova</span>}
    </div>
  </div>;

  // ---- Playhead ------------------------------------------------------------------
  function timeAtPointer(event: ReactPointerEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return roundTime(Math.max(0, (event.clientX - rect.left) / pps));
  }

  function scrubStart(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    props.onPlayheadChange(timeAtPointer(event));
  }

  function scrubMove(event: ReactPointerEvent<HTMLElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) props.onPlayheadChange(timeAtPointer(event));
  }

  // ---- Marcadores ----------------------------------------------------------------
  /** Clique seleciona e leva o playhead; arrastar muda o tempo (gruda nas bordas dos clipes; Alt desliga). */
  function beginMarkerDrag(event: ReactPointerEvent<HTMLElement>, marker: Marker) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const startX = event.clientX;
    let time: number | null = null;
    const targets = snapTargetsFor("", clips, playhead).concat(props.markers.filter((entry) => entry.id !== marker.id).map((entry) => entry.time));
    const move = (e: PointerEvent) => {
      const dx = e.clientX - startX;
      if (time === null && Math.abs(dx) < DRAG_START_PX) return;
      const raw = Math.max(0, marker.time + dx / pps);
      time = roundTime(e.altKey ? raw : nearestSnap(raw, targets, SNAP_PX / pps) ?? raw);
      setMarkerDrag({ id: marker.id, time });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      setMarkerDrag(null);
      if (!commit) return;
      if (time !== null && time !== marker.time) propsRef.current.onUpdateMarker(marker.id, { time });
      propsRef.current.onSelectMarker({ ...marker, time: time ?? marker.time });
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") finish(false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
  }

  const markerTime = (marker: Marker) => markerDrag?.id === marker.id ? markerDrag.time : marker.time;

  // ---- Área vazia: clique leva o playhead, arraste seleciona com um retângulo --------
  function beginMarquee(event: ReactPointerEvent<HTMLElement>, lane: boolean) {
    if (event.target !== event.currentTarget || event.button !== 0) return;
    const box = tracksRef.current!.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    marqueeRef.current = { x0: x, y0: y, x1: x, y1: y, startX: event.clientX, startY: event.clientY, active: false,
      base: event.ctrlKey || event.metaKey || event.shiftKey ? selectedIds : [], time: lane ? timeAtPointer(event) : null };
    setMarquee(marqueeRef.current);
  }

  const selecting = marquee !== null;
  useEffect(() => {
    if (!selecting) return;
    const move = (event: PointerEvent) => {
      const current = marqueeRef.current, content = tracksRef.current;
      if (!current || !content) return;
      if (!current.active && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_START_PX) return;
      const box = content.getBoundingClientRect();
      marqueeRef.current = { ...current, active: true, x1: Math.min(Math.max(0, event.clientX - box.left), box.width), y1: Math.min(Math.max(0, event.clientY - box.top), box.height) };
      setMarquee(marqueeRef.current);
    };
    const finish = (commit: boolean) => {
      const current = marqueeRef.current, content = tracksRef.current;
      marqueeRef.current = null;
      setMarquee(null);
      if (!commit || !current || !content) return;
      const { onSelectClip, onSelectClips, onPlayheadChange } = propsRef.current;
      if (!current.active) {
        if (!current.base.length) onSelectClip(null);
        if (current.time !== null) onPlayheadChange(current.time);
        return;
      }
      const box = content.getBoundingClientRect();
      const left = Math.min(current.x0, current.x1), right = Math.max(current.x0, current.x1), top = Math.min(current.y0, current.y1), bottom = Math.max(current.y0, current.y1);
      const hit = [...content.querySelectorAll<HTMLElement>(".track-row:not(.locked) [data-clip-id]")].filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left - box.left < right && rect.right - box.left > left && rect.top - box.top < bottom && rect.bottom - box.top > top;
      }).map((element) => element.dataset.clipId!);
      onSelectClips(expandGroups([...new Set([...current.base, ...hit])], propsRef.current.clips));
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") finish(false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [selecting]);

  // ---- Zoom ----------------------------------------------------------------------
  function zoomTo(nextPps: number, anchorClientX?: number) {
    const scroller = scrollRef.current;
    const clamped = Math.min(MAX_PPS, Math.max(MIN_PPS, nextPps));
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      // Mantém parado o instante sob o cursor (ou o playhead, nos botões).
      const offsetX = anchorClientX !== undefined
        ? anchorClientX - rect.left
        : Math.min(Math.max(playhead * pps - scroller.scrollLeft + LANE_X, 0), scroller.clientWidth);
      const time = Math.max(0, (scroller.scrollLeft + offsetX - LANE_X) / pps);
      zoomAnchorRef.current = { time, offsetX };
    }
    setPps(clamped);
  }

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const anchor = zoomAnchorRef.current;
    if (!scroller || !anchor) return;
    zoomAnchorRef.current = null;
    scroller.scrollLeft = Math.max(0, anchor.time * pps + LANE_X - anchor.offsetX);
  }, [pps]);

  // Ctrl + roda do mouse = zoom (listener nativo para poder bloquear o zoom da página).
  const zoomRef = useRef(zoomTo);
  zoomRef.current = zoomTo;
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      zoomRef.current(ppsRef.current * (event.deltaY < 0 ? 1.2 : 1 / 1.2), event.clientX);
    };
    scroller.addEventListener("wheel", wheel, { passive: false });
    return () => scroller.removeEventListener("wheel", wheel);
  }, []);

  function zoomToFit() {
    const scroller = scrollRef.current;
    if (!scroller || totalDuration <= 0) return;
    // Mesma folga de 4 s usada na largura da faixa, para não sobrar barra de rolagem.
    const available = scroller.clientWidth - LANE_X - 12;
    setPps(Math.min(MAX_PPS, Math.max(MIN_PPS, available / (totalDuration + 4))));
    scroller.scrollLeft = 0;
  }

  // ---- Barra do clipe selecionado ------------------------------------------------
  function commitDurationDraft() {
    if (!selectedClip) return;
    const value = parseSeconds(durationDraft);
    if (!Number.isFinite(value) || value <= 0) {
      setDurationDraft(formatSeconds(selectedClip.duration));
      props.onNotice("Duração inválida. Digite um número em segundos, por exemplo 8 ou 2,5.");
      return;
    }
    const roomToNext = freeBounds(selectedClip, clips).maxEnd - selectedClip.start;
    const duration = roundTime(Math.min(clampClipDuration(selectedClip, selectedSource, value), Math.max(roomToNext, selectedClip.duration)));
    props.onUpdateClip(selectedClip.id, { duration });
    setDurationDraft(formatSeconds(duration));
    if (duration < value) {
      props.onNotice(duration >= roomToNext - 1e-6 && roomToNext < clampClipDuration(selectedClip, selectedSource, value)
        ? `O próximo clipe começa em ${formatTimecode(selectedClip.start + roomToNext)}. A duração foi limitada para não sobrepor.`
        : `Só há ${formatSeconds(duration)}s de mídia a partir do ponto de entrada. A duração foi limitada a esse valor.`);
    }
  }

  function nudgeSelected(delta: number) {
    if (!selectedClip) return;
    // Empurrar para quando encosta no vizinho (não sobrescreve).
    const { minStart, maxEnd } = freeBounds(selectedClip, clips);
    const start = Math.min(Math.max(selectedClip.start + delta, minStart), maxEnd - selectedClip.duration);
    props.onUpdateClip(selectedClip.id, { start: roundTime(Math.max(0, start)) });
  }

  // ---- Render --------------------------------------------------------------------
  /** Cortes entre clipes colados: losango = tem transição (clique abre); "+" = adicionar (Dissolver). */
  function renderCuts(track: Track) {
    return clips.filter((clip) => clip.trackId === track.id && previousAdjacent(clip, clips)).map((clip) => {
      const has = Boolean(clip.transition);
      const label = has ? `${TRANSITION_TYPES.find((entry) => entry.id === clip.transition!.type)?.label} · ${formatSeconds(clip.transition!.duration)}s` : "";
      return <button key={`cut-${clip.id}`} className={`cut-marker ${has ? "has" : "add"}`} style={{ left: clip.start * pps }}
        disabled={track.locked}
        title={has ? `Transição: ${label} (clique para ajustar)` : "Adicionar transição neste corte"}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); if (has) props.onSelectClip(clip); else props.onAddTransition(clip.id); }}>
        {has ? <span className="cut-diamond" /> : "+"}
      </button>;
    });
  }

  function renderClip(clip: TimelineClip, locked: boolean, laneHeight: number) {
    const item = mediaById.get(clip.mediaId);
    const audio = item?.kind === "audio";
    const geometry = geometryOf(clip);
    const width = Math.max(4, geometry.duration * pps);
    const narrow = width < NARROW_CLIP_PX;
    const classes = ["timeline-clip", audio ? "audio-clip" : "video-clip", item?.kind === "image" ? "image-clip" : "", clip.text ? "text-clip" : "",
      selectedSet.has(clip.id) ? "selected" : "", narrow ? "narrow" : "", drag?.clipId === clip.id || drag?.groupNow.has(clip.id) ? "dragging" : ""].join(" ");
    const handleWidth = Math.min(7, width / 3);
    const sound = item && item.kind !== "image";
    const fades = sound ? effectiveFades({ ...clip, duration: geometry.duration }) : { fadeIn: 0, fadeOut: 0 };
    const volume = clipVolume(clip);
    return <div key={clip.id} data-clip-id={clip.id} className={classes} style={{ left: geometry.start * pps, width }}
      onPointerDown={(event) => beginDrag(event, clip, "move")}
      title={`${clip.text ? `Texto: ${textLabel(clip.text)}` : item?.name ?? "Mídia não vinculada"} · ${formatSeconds(geometry.duration)}s${sound && volume !== 1 ? ` · volume ${formatPercent(volume)}` : ""}`}>
      {!audio && !clip.text && item && laneHeight >= THUMB_MIN_HEIGHT && <ClipThumbs item={item} time={geometry.inPoint} />}
      {sound && item && <ClipWaveform item={item} inPoint={geometry.inPoint} sourceSpan={geometry.duration * clipSpeed(clip)} width={width} height={Math.max(12, laneHeight - 11)} />}
      {clip.group && groups.has(clip.group) && <div className="clip-group" title="Clipe agrupado" style={{ background: groupColors.get(clip.group) }} />}
      {fades.fadeIn > 0 && <div className="clip-fade in" style={{ width: fades.fadeIn * pps }} />}
      {fades.fadeOut > 0 && <div className="clip-fade out" style={{ width: fades.fadeOut * pps }} />}
      {!audio && (clip.animIn || clip.animOut) && (() => {
        const anims = effectiveAnimations({ ...clip, duration: geometry.duration });
        return <>
          {anims.inDur > 0 && <div className="clip-anim in" title="Animação de entrada" style={{ width: anims.inDur * pps }} />}
          {anims.outDur > 0 && <div className="clip-anim out" title="Animação de saída" style={{ width: anims.outDur * pps }} />}
        </>;
      })()}
      {!narrow && clip.keys && <KeyMarks clip={clip} duration={geometry.duration} shift={drag?.clipId === clip.id && drag.mode === "trim-start" ? geometry.duration - clip.duration : 0}
        pps={pps} locked={locked} playhead={playhead} onSelect={() => props.onSelectClip(clip)} onSeek={props.onPlayheadChange} onEditClip={props.onEditClip} />}
      {!locked && <div className="clip-handle start" style={{ width: handleWidth }} onPointerDown={(event) => beginDrag(event, clip, "trim-start")} />}
      {!narrow && (clip.text ? <Type size={13} /> : audio ? <AudioLines size={13} /> : <Film size={13} />)}
      {!narrow && <span>{clip.text ? textLabel(clip.text) : item?.name ?? (audio ? "Áudio" : "Mídia não vinculada")}</span>}
      {!narrow && sound && volume !== 1 && <em className="clip-volume" title="Volume do clipe">{formatPercent(volume)}</em>}
      {!narrow && clipSpeed(clip) !== 1 && <em className="clip-speed" title="Velocidade do clipe">{Math.round(clipSpeed(clip) * 100)}%</em>}
      {!narrow && !locked && <button title="Remover clipe" onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); props.onRemoveClip(clip.id); }}><X size={12} /></button>}
      {!locked && <div className="clip-handle end" style={{ width: handleWidth }} onPointerDown={(event) => beginDrag(event, clip, "trim-end")} />}
    </div>;
  }

  /** Arrastar a borda de baixo do nome da trilha muda a altura dela (duplo clique volta ao normal). */
  function beginTrackResize(event: ReactPointerEvent<HTMLDivElement>, track: Track) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY, from = trackHeight(track), gesture = `${track.id}:${Date.now()}`;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => props.onSetTrackHeight(track.id, from + moveEvent.clientY - startY, gesture);
    const up = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", up); target.removeEventListener("pointercancel", up); };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }

  function renderTrackHeader(track: Track) {
    const sameKind = tracks.filter((entry) => entry.kind === track.kind).length;
    const empty = !clips.some((clip) => clip.trackId === track.id);
    return <div className={`track-label ${track.kind}`}>
      <div className="track-resize" title="Arraste para mudar a altura da trilha (duplo clique volta ao normal)"
        onPointerDown={(event) => beginTrackResize(event, track)} onDoubleClick={() => props.onSetTrackHeight(track.id, DEFAULT_TRACK_HEIGHT)} />
      <b>{trackLabel(track, tracks)}</b>
      {track.kind === "video" && <button className={track.hidden ? "active" : ""} title={track.hidden ? "Mostrar trilha no preview" : "Ocultar trilha no preview"}
        onClick={() => props.onToggleTrack(track.id, "hidden")}>{track.hidden ? <EyeOff size={12} /> : <Eye size={12} />}</button>}
      <button className={track.muted ? "active" : ""} title={track.muted ? "Ativar som da trilha" : "Silenciar trilha"}
        onClick={() => props.onToggleTrack(track.id, "muted")}>{track.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}</button>
      <button className={track.locked ? "active" : ""} title={track.locked ? "Destravar trilha" : "Travar trilha"}
        onClick={() => props.onToggleTrack(track.id, "locked")}>{track.locked ? <Lock size={12} /> : <LockOpen size={12} />}</button>
      {empty && sameKind > 1 && <button title="Remover trilha vazia" onClick={() => props.onRemoveTrack(track.id)}><Trash2 size={12} /></button>}
      <input className="track-volume" type="range" min={0} max={100} step={1} value={Math.round(trackVolume(track) * 100)}
        disabled={track.locked} aria-label={`Volume da trilha ${trackLabel(track, tracks)}`}
        title={`Volume da trilha: ${formatPercent(trackVolume(track))} (duplo clique volta a 100%)`}
        onChange={(event) => props.onSetTrackVolume(track.id, Number(event.target.value) / 100)}
        onDoubleClick={() => props.onSetTrackVolume(track.id, 1)} />
    </div>;
  }

  const dragInfo = drag?.moved ? `${formatTimecode(drag.preview.start)} → ${formatTimecode(clipEnd(drag.preview))} · ${formatSeconds(drag.preview.duration)}s` : null;

  return (
    <div className="timeline-panel panel" onPointerDownCapture={catchDoublePress}
      onClickCapture={(event) => { if (swallowClickRef.current) { swallowClickRef.current = false; event.stopPropagation(); event.preventDefault(); } }}>
      <div className="timeline-toolbar">
        <div><span className="eyebrow">EDIÇÃO</span><h2>Timeline</h2></div>
        <div className="timeline-actions">
          <div className="edit-controls">
            <button className="icon-button small" title="Desfazer (Ctrl+Z)" onClick={props.onUndo} disabled={!props.canUndo}><Undo2 size={14} /></button>
            <button className="icon-button small" title="Refazer (Ctrl+Y)" onClick={props.onRedo} disabled={!props.canRedo}><Redo2 size={14} /></button>
            <button className="icon-button small" title="Dividir no playhead (S)" onClick={props.onSplit} disabled={!clips.length}><SquareSplitHorizontal size={14} /></button>
            <button className="icon-button small" title="Duplicar os clipes selecionados (Ctrl+D)" onClick={props.onDuplicate} disabled={!selectedIds.length || selectedLocked}><Copy size={14} /></button>
            <button className={`icon-button small ripple-toggle ${props.ripple ? "on" : ""}`} aria-pressed={props.ripple} onClick={props.onToggleRipple}
              title={props.ripple ? "Edição em cascata LIGADA (R): aparar ou remover um clipe puxa os seguintes da trilha, sem deixar buraco. Clique para desligar."
                : "Edição em cascata desligada (R): clique para ligar — aparar ou remover um clipe puxa os seguintes da trilha, sem deixar buraco."}><Magnet size={14} /></button>
            <button className="icon-button small" title="Marcador no playhead (M) · Ctrl+← e Ctrl+→ vão de um marcador ao outro" onClick={props.onAddMarker}><Bookmark size={14} /></button>
            <button className="icon-button small record-toggle" title="Gravar narração pelo microfone, a partir do playhead" onClick={props.onRecord}><Mic size={14} /></button>
          </div>
          <span className="timeline-timecode" title="Posição do playhead (← → move, Shift = 1s)">{formatTimecode(playhead)}</span>
          <div className="zoom-controls">
            <button className="icon-button small" title="Diminuir zoom (Ctrl + roda do mouse)" onClick={() => zoomTo(pps / 1.25)} disabled={pps <= MIN_PPS}><ZoomOut size={14} /></button>
            <input type="range" aria-label="Zoom da timeline" min={Math.log(MIN_PPS)} max={Math.log(MAX_PPS)} step={0.01} value={Math.log(pps)} onChange={(event) => zoomTo(Math.exp(Number(event.target.value)))} />
            <button className="icon-button small" title="Aumentar zoom (Ctrl + roda do mouse)" onClick={() => zoomTo(pps * 1.25)} disabled={pps >= MAX_PPS}><ZoomIn size={14} /></button>
            <button className="icon-button small" title="Ajustar a timeline à janela" onClick={zoomToFit} disabled={totalDuration <= 0}><Maximize2 size={13} /></button>
          </div>
          <label className="ratio-select" title="Altura de todas as trilhas (cada uma também se ajusta arrastando a borda de baixo do nome dela)"> <span>Altura</span>
            <select value={allHeightPreset} onChange={(event) => { const preset = TRACK_HEIGHT_PRESETS.find((entry) => entry.id === event.target.value); if (preset) props.onSetTrackHeight(null, preset.height); }}>
              {allHeightPreset === "" && <option value="">Misturada</option>}
              {TRACK_HEIGHT_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
            </select><ChevronDown size={13} /></label>
          <label className="ratio-select"> <span>Formato</span><select value={ratio} onChange={(event) => props.onRatioChange(event.target.value)}><option>16:9</option><option>9:16</option><option>1:1</option><option>3:4</option><option>4:5</option></select><ChevronDown size={13} /></label>
          <button className="button secondary compact" onClick={props.onAddClip} disabled={!canAddClip}><Plus size={14} /> Adicionar clipe</button>
        </div>
      </div>

      {selectedIds.length > 1 && <div className="clip-edit-controls">
        <span>{selectedIds.length} clipes selecionados</span>
        <button className="button secondary compact" onClick={() => props.onNudge(-0.5)}>← 0,5s</button>
        <button className="button secondary compact" onClick={() => props.onNudge(0.5)}>0,5s →</button>
        <button className="button secondary compact" title="Copiar (Ctrl+C); Ctrl+V cola no playhead" onClick={props.onCopy}>Copiar</button>
        <button className="button secondary compact" title="Copia para o fim das trilhas (Ctrl+D)" onClick={props.onDuplicate}><Copy size={12} /> Duplicar</button>
        {(selectedGroups.size > 1 || selectedGroups.has(null)) && <button className="button secondary compact" title="Unir num grupo: clicar em um seleciona todos (Ctrl+G)" onClick={props.onGroup}><Group size={12} /> Agrupar</button>}
        {[...selectedGroups].some(Boolean) && <button className="button secondary compact" title="Desfazer o grupo (Ctrl+Shift+G)" onClick={props.onUngroup}><Ungroup size={12} /> Desagrupar</button>}
        {groupSound && silenceButton(groupSound.id)}
        {voiceClips.length > 0 && <VoiceControl clips={voiceClips} media={mediaById} onChange={(level) => props.onSetVoice(voiceClips.map((clip) => clip.id), level)} />}
        <button className="button secondary compact" title="Remover todos os selecionados (Del)" onClick={props.onRemoveSelected}><X size={12} /> Remover</button>
      </div>}
      {selectedClip && <div className="clip-edit-controls">
        <span>Clipe selecionado</span>
        <span className="clip-edit-name" title={selectedMedia?.name}>{selectedMedia?.name}</span>
        {selectedLocked ? <span className="clip-edit-hint"><Lock size={11} /> trilha travada</span> : <>
          <button className="button secondary compact" onClick={() => nudgeSelected(-0.5)} disabled={selectedClip.start <= 0}>← 0,5s</button>
          <button className="button secondary compact" onClick={() => nudgeSelected(0.5)}>0,5s →</button>
          <span>Início {formatTimecode(selectedClip.start)}</span>
          <label>Duração <input type="text" inputMode="decimal" aria-label="Duração do clipe em segundos" value={durationDraft}
            onChange={(event) => setDurationDraft(event.target.value)}
            onBlur={commitDurationDraft}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") { setDurationDraft(formatSeconds(selectedClip.duration)); event.currentTarget.blur(); }
            }} />s</label>
          {selectedSource !== null && <span className="clip-edit-hint">máx. {formatSeconds(maxClipDuration(selectedClip, selectedSource))}s</span>}
          {selectedMedia && (selectedMedia.kind === "video" || /\.gif$/i.test(selectedMedia.name)) && <label title="Mais rápido = clipe mais curto; mais lento = mais longo (o mesmo trecho da mídia)">Velocidade
            <select value={clipSpeed(selectedClip)} aria-label="Velocidade do clipe" onChange={(event) => props.onSetClipSpeed(selectedClip.id, Number(event.target.value))}>
              {(SPEED_OPTIONS.includes(clipSpeed(selectedClip)) ? SPEED_OPTIONS : [...SPEED_OPTIONS, clipSpeed(selectedClip)].sort((a, b) => a - b))
                .map((speed) => <option key={speed} value={speed}>{String(speed).replace(".", ",")}×</option>)}
            </select></label>}
          {selectedClip.inPoint > 0 && <span className="clip-edit-hint">entrada na mídia {formatSeconds(selectedClip.inPoint)}s</span>}
          {selectedMedia?.kind === "video" && trackOf(selectedClip) && tracks.find((track) => track.id === trackOf(selectedClip))?.kind === "video" &&
            <button className="button secondary compact" disabled={clipVolume(selectedClip) === 0}
              title={clipVolume(selectedClip) === 0 ? "O som deste vídeo já está separado (ou mudo)" : "Separar o som do vídeo: ele vira um clipe numa trilha de áudio e o vídeo fica mudo"}
              onClick={() => props.onDetachAudio(selectedClip.id)}><Unlink size={12} /> Separar áudio</button>}
          {selectedMedia && !selectedClip.text && (selectedMedia.kind === "video" || selectedMedia.kind === "image") &&
            <button className="button secondary compact" title="Escolher o pedaço da imagem/vídeo que aparece" onClick={() => props.onOpenCrop(selectedClip.id)}><CropIcon size={12} /> {selectedClip.crop ? "Corte…" : "Cortar…"}</button>}
          <button className="button secondary compact" title="Remover clipe da timeline" onClick={() => props.onRemoveClip(selectedClip.id)}><X size={12} /> Remover</button>
        </>}
      </div>}
      {selectedMarker && <MarkerBar marker={selectedMarker} markers={props.markers} onChange={props.onUpdateMarker} onSelect={props.onSelectMarker} onRemove={props.onRemoveMarker} onNotice={props.onNotice} />}
      {selectedCaption && <CaptionEditBar caption={selectedCaption} onChange={props.onUpdateCaption} onRemove={props.onRemoveCaption} onNotice={props.onNotice} onResetPosition={props.onResetCaptionPosition} />}
      {selectedClip && selectedHasSound && !selectedLocked && <div className="clip-edit-controls clip-audio-controls">
        <span><Volume2 size={11} /> Som</span>
        <label>Volume <input className="clip-volume-range" type="range" min={0} max={100} step={1} value={Math.round(volumeNow * 100)}
          aria-label="Volume do clipe" title={volumeKeyed ? "Com keyframes: muda o volume no instante do playhead" : "Duplo clique volta a 100%"}
          disabled={volumeKeyed && timeInClip(selectedClip, playhead) === null}
          onChange={(event) => setVolumeNow(Number(event.target.value) / 100)}
          onDoubleClick={() => setVolumeNow(1)} />
          <b className="mono">{formatPercent(volumeNow)}</b></label>
        <KeyButton clip={selectedClip} channel="volume" playhead={playhead} onEditClip={props.onEditClip} onSeek={props.onPlayheadChange} />
        {volumeKeyed && <button className="button secondary compact" title="Escolher a curva do volume entre os keyframes" aria-label="Curva do volume" onClick={props.onOpenVolumeCurve}><Spline size={12} /></button>}
        <button className="button secondary compact" title="Silenciar só este clipe"
          onClick={() => props.onUpdateClipAudio(selectedClip.id, { volume: clipVolume(selectedClip) > 0 ? 0 : 1 })}>
          {clipVolume(selectedClip) > 0 ? <><VolumeX size={12} /> Mudo</> : <><Volume2 size={12} /> Som</>}</button>
        {silenceButton(selectedClip.id)}
        <VoiceControl clips={[selectedClip]} media={mediaById} onChange={(level) => props.onSetVoice([selectedClip.id], level)} />
        <label>Fade in <input type="text" inputMode="decimal" aria-label="Fade de entrada em segundos" value={fadeInDraft}
          onChange={(event) => setFadeInDraft(event.target.value)} onBlur={() => commitFade("fadeIn")}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />s</label>
        <label>Fade out <input type="text" inputMode="decimal" aria-label="Fade de saída em segundos" value={fadeOutDraft}
          onChange={(event) => setFadeOutDraft(event.target.value)} onBlur={() => commitFade("fadeOut")}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />s</label>
      </div>}

      <div className="timeline-scroll" ref={scrollRef} onPointerDown={(event) => beginMarquee(event, false)}>
        <div className="timeline-tracks" ref={tracksRef} onPointerDown={(event) => beginMarquee(event, false)} style={{ width: laneWidth + TRACK_LABEL_PX }}>
          <div className="ruler-head">
          <div className="ruler-row">
            <div className="ruler-corner" />
            <div className="timeline-ruler" style={{ width: laneWidth }} onPointerDown={scrubStart} onPointerMove={scrubMove}>
              {Array.from({ length: tickCount }, (_, i) => <span key={i} style={{ left: i * stepPx }}>{formatTimecode(i * step)}</span>)}
            </div>
          </div>
          {props.markers.length > 0 && <div className="marker-row">
            <div className="marker-corner"><Bookmark size={10} /> Marcadores</div>
            <div className="marker-lane" style={{ width: laneWidth }} onPointerDown={scrubStart} onPointerMove={scrubMove}>
              {props.markers.map((marker) => <button key={marker.id} data-marker-id={marker.id} style={{ left: markerTime(marker) * pps, "--marker": marker.color } as CSSProperties}
                className={`timeline-marker ${marker.id === props.selectedMarkerId ? "selected" : ""}`} title={`${marker.name || "Marcador"} · ${formatTimecode(markerTime(marker))} (arraste para mover)`}
                onPointerDown={(event) => beginMarkerDrag(event, marker)}>{marker.name}</button>)}
            </div>
          </div>}
          </div>
          {orderedTracks.map((track) => {
            const dropTarget = drag?.moved && drag.trackId === track.id && drag.mode === "move";
            const laneHeight = trackHeight(track);
            return <div key={track.id} className={`track-row ${track.locked ? "locked" : ""} ${track.hidden ? "hidden-track" : ""} ${laneHeight < 36 ? "short" : ""}`}
              style={{ "--lane-h": `${laneHeight}px` } as CSSProperties}>
              {renderTrackHeader(track)}
              <div className={`track-lane ${track.kind === "audio" ? "audio-lane" : ""} ${dropTarget ? "drop-target" : ""}`} data-track-id={track.id}
                style={{ width: laneWidth, backgroundImage: laneBackground }} onPointerDown={(event) => beginMarquee(event, true)}
>
                {clips.filter((clip) => trackOf(clip) === track.id).map((clip) => renderClip(clip, track.locked, laneHeight))}
                {track.kind === "video" && !drag && renderCuts(track)}
                {mediaGhost(track.id)}
              </div>
            </div>;
          })}
          {newTrackDrop("video")}
          {newTrackDrop("audio")}
          <CaptionLane captions={props.captions} selectedCaptionId={props.selectedCaptionId} visible={props.captionsVisible}
            pps={pps} laneWidth={laneWidth} laneBackground={laneBackground} playhead={playhead}
            clipEdges={clips.flatMap((clip) => [clip.start, clipEnd(clip)])}
            onSelect={(id) => { props.onSelectCaption(id); if (id) props.onSelectClip(null); }}
            onChange={props.onUpdateCaption} onAdd={props.onAddCaption} onToggleVisible={props.onToggleCaptions}
            onPlayheadChange={props.onPlayheadChange} />
          {props.markers.map((marker) => <div key={marker.id} className="marker-line" style={{ left: TRACK_LABEL_PX + markerTime(marker) * pps, background: marker.color }} />)}
          {marquee?.active && <div className="timeline-marquee" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0) }} />}
          <div className="timeline-playhead" style={{ left: TRACK_LABEL_PX + playhead * pps }} />
        </div>
        {clips.length === 0 && <div className="timeline-empty"><Scissors size={16} /> Importe uma mídia e clique em + para adicioná-la à timeline.</div>}
      </div>

      <div className="timeline-footer">
        <span className="track-add">
          <button onClick={() => props.onAddTrack("video")} title="Adicionar trilha de vídeo"><Plus size={11} /> Vídeo</button>
          <button onClick={() => props.onAddTrack("audio")} title="Adicionar trilha de áudio"><Plus size={11} /> Áudio</button>
          {clips.length} clipe(s) · duração {formatTimecode(totalDuration)}
        </span>
        <span>{mediaDragging ? mediaDropInfo ?? "Arraste até uma trilha e solte no ponto que quiser" : dragInfo ?? "Arraste para mover · bordas aparam · Ctrl ou Shift + clique, ou arraste no vazio, para selecionar vários · S divide · Del remove"}</span>
      </div>
    </div>
  );
}
