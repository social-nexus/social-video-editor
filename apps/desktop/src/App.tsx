import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { PointerEvent as ReactPointerEvent, CSSProperties } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { GUIDE_OPTIONS, loadGuides, nextZoom, previewSize, saveGuides, ZOOM_STEPS, type PreviewGuides } from "./lib/guides";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emitTo, listen } from "@tauri-apps/api/event";
import { EVENT_CLOSED, EVENT_EDIT, EVENT_READY, EVENT_STATE, EVENT_TRANSPORT, PREVIEW_LABEL, PREVIEW_QUERY, shareMedia, type PreviewEdit, type PreviewProject, type PreviewTransport } from "./lib/previewSync";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { AudioLines, Clapperboard, Download, Home, FolderInput, FolderOpen, FolderPlus, Image as ImageIcon, Import, Layers3, Music2, Pause, Play, Plus, Save, Settings2, Sparkles, Video, WandSparkles, X, MonitorPlay, Layers, Crop, Palette, Shuffle, Captions, SlidersHorizontal, Type, Minimize2, Expand, PictureInPicture2, LayoutGrid, ZoomIn, ZoomOut } from "lucide-react";
import { DEFAULT_MARKER_COLOR, markerAt, neighborMarker, nextMarkerName, validMarkers } from "./lib/markers";
import type { Marker, Caption, CaptionStyle, ClipAudio, ClipMotion, ClipGeometry, ClipPlacement, MediaItem, MediaKind, TimelineClip, VoiceLevel, TimelineState, Track, TrackKind, ClipTransition, TransitionType, ClipColor, TrackDucking, ClipText, ClipCrop, ClipLut } from "./types";
import { DEFAULT_CAPTION_STYLE } from "./types";
import { formatSeconds, formatTimecode, roundTime } from "./lib/time";
import { appSettings } from "./lib/settings";
import { fileNameOf, formatSize, kindFromFileName, kindOfFile, MEDIA_EXTENSIONS, probeMediaDuration } from "./lib/media";
import { useVoicePreparation } from "./lib/voiceStore";
import { validVoice } from "./lib/voice";
import SpeechDialog from "./components/SpeechDialog";
import { placeCaptions, speechSources } from "./lib/speech";
import { cancelDownload, cancelSpeech, downloadSpeechModel, MODEL_BYTES, speechReady, transcribe } from "./lib/speechStore";
import { retimeCaption, validWordTimes } from "./lib/captionTimes";
import SilenceDialog, { type SilenceCut } from "./components/SilenceDialog";
import { applyCuts, linkedClips, timeAfterCuts } from "./lib/silence";
import { groupClips, nudgeRoom, pasteCopies, placeClips, regroupAfterSplit, removeClips, renewGroups, ungroupClips } from "./lib/selection";
import { clipEnd, sourceDurationOf, splitClip, rippleFollowers, shiftClips , changeClipSpeed, clipSpeed } from "./lib/timeline";
import { clampFade, formatPercent } from "./lib/audio";
import { formatCaptions, newCaptionAt, parseCaptions, shiftCaptions, sortCaptions, type CaptionFormat } from "./lib/captions";
import CaptionsPanel, { CaptionOverlay } from "./components/CaptionsPanel";
import EffectsPanel, { type ApplyAllOptions, type EffectsChange, type EffectsSection } from "./components/EffectsPanel";

type PropsTab = "media" | "text" | EffectsSection | "audio" | "captions";
import { makeMotion, MOTION_PRESETS, presetForIndex } from "./lib/effects";
import { validAnimation } from "./lib/animations";
import { validCaptionStyle } from "./lib/captionWords";
import { trackLabel, defaultTracks, firstTrackFor, newTrack, trackEnd, trackKindFor, overlayTrack , clampTrackHeight, DEFAULT_TRACK_HEIGHT, trackHeight, validTrackHeight } from "./lib/tracks";
import { emptyHistory, mapHistory, record, redo, undo, type History } from "./lib/history";
import Timeline, { type TrackFlag } from "./components/Timeline";
import ProgramMonitor from "./components/ProgramMonitor";
import AssemblyDialog from "./components/AssemblyDialog";
import ExportDialog, { type ExportRequest } from "./components/ExportDialog";
import { AgentApproval, AgentBadge, useAgent } from "./components/AgentPanel";
import { AGENT_KEY, AgentHost, type EditorApi } from "./lib/agentHost";
import { frameAt } from "./lib/frame";
import { loadLevels } from "./lib/loudness";
import { analyzeReference, referenceFrames } from "./lib/reference";
import StartScreen from "./components/StartScreen";
import MixerPanel from "./components/MixerPanel";
import SettingsDialog from "./components/SettingsDialog";
import Splitter from "./components/Splitter";
import { clampSide, clampTimeline, DEFAULT_DOCKS, loadDocks, loadLayout, moveDock, sameDocks, saveDocks, saveLayout, type Docks, type PanelId, type PanelLayout } from "./lib/layout";
import UnsavedDialog from "./components/UnsavedDialog";
import { validPlacement, isValidFit } from "./lib/placement";
import { placeClipAt, shiftKeys, validKeys, validOpacity } from "./lib/keyframes";
import { CurveFields } from "./components/KeyframeFields";
import { DEFAULT_TEXT_DURATION, makeText, templateClip, TEXT_MEDIA_ID, validText, type TextTemplate } from "./lib/text";
import TextPanel from "./components/TextPanel";
import RecordPanel, { type RecordOptions } from "./components/RecordPanel";
import { encodeWav, recordingFileName } from "./lib/recorder";
import { toBase64 } from "./lib/textExport";
import { validLoop } from "./lib/loops";
import { validChroma } from "./lib/chroma";
import { validMatte } from "./lib/matteCore";
import { validCrop } from "./lib/crop";
import CropEditor, { type CropTarget } from "./components/CropEditor";
import { CROP_LABEL, CROP_QUERY, EVENT_CROP_APPLY, EVENT_CROP_OPEN, EVENT_CROP_READY, type CropApply } from "./components/CropWindow";
import { AUTOSAVE_DELAY_MS, newAutosaveId, readRecovery, withAutosaveMeta, type Recovery } from "./lib/autosave";
import { validColor } from "./lib/color";
import { validLut } from "./lib/lut";
import { validAmount } from "./lib/blur";
import { validBlend } from "./lib/blend";
import { DEFAULT_DUCKING, validDucking } from "./lib/audio";
import { makeTransition, mixTransitions, previousAdjacent, validTransition } from "./lib/transitions";
import { endDrag, moveDrag, resolveDrop, type DragPayload, type DropSpot } from "./lib/dragMedia";
import { forgetProject, loadRecent, projectFileName, rememberProject, setRecentThumb, thumbnailSource, type RecentProject, formatWhen } from "./lib/recent";
import { applyPlan, type AssemblyPlan } from "./lib/autoassemble";

type FileInfo = { exists: boolean; size: number };
type PreviewMode = "program" | "source";

const NO_MARKERS: Marker[] = [];
const timelineEndOf = (state: Pick<TimelineState, "clips" | "captions">) => Math.max(
  state.clips.reduce((max, clip) => Math.max(max, clipEnd(clip)), 0),
  state.captions.reduce((max, caption) => Math.max(max, caption.end), 0),
);
/** Movimento salvo no projeto, validado (null se inválido). */
function validMotion(value: any): ClipMotion | null {
  const frame = (entry: any) => entry && [entry.scale, entry.x, entry.y].every((n) => typeof n === "number" && Number.isFinite(n)) && entry.scale >= 1 && entry.scale <= 4
    ? { scale: entry.scale, x: entry.x, y: entry.y } : null;
  const from = frame(value?.from), to = frame(value?.to);
  const presets = [...MOTION_PRESETS.map((entry) => entry.id), "custom"];
  if (!from || !to || !presets.includes(value.preset) || value.preset === "none") return null;
  const intensity = Number(value.intensity);
  return { preset: value.preset, intensity: Number.isFinite(intensity) ? intensity : 0.15, smooth: value.smooth !== false, from, to };
}
const inTauri = () => "__TAURI_INTERNALS__" in window;
/** "9:16" → 0,5625 (largura / altura). */
const aspectOf = (ratio: string) => { const [w, h] = ratio.split(":").map(Number); return w > 0 && h > 0 ? w / h : 16 / 9; };

export default function App() {
  const inputRef = useRef<HTMLInputElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const [previewTime, setPreviewTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewMode, setPreviewMode] = useState<PreviewMode>("program");
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineState>(() => ({ tracks: defaultTracks(), clips: [], captions: [] }));
  const [selectedCaptionId, setSelectedCaptionId] = useState<string | null>(null);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(DEFAULT_CAPTION_STYLE);
  const captionInputRef = useRef<HTMLInputElement>(null);
  /** Clipes selecionados na timeline (o último é o de partida do Shift + clique). */
  const [selection, setSelection] = useState<string[]>([]);
  const setSelectedClipId = (id: string | null) => setSelection(id ? [id] : []);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [projectName, setProjectName] = useState("Projeto sem título");
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [ratio, setRatio] = useState(() => appSettings().defaultRatio);
  const [appVersion, setAppVersion] = useState("0.2.0");
  const [notice, setNotice] = useState("Seu espaço de edição está pronto.");
  const [assemblyOpen, setAssemblyOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  /** Tamanhos dos painéis (divisórias arrastáveis), guardados neste computador. */
  const [layout, setLayout] = useState<PanelLayout>(() => loadLayout());
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const workspaceRef = useRef<HTMLElement>(null);
  const centerRef = useRef<HTMLElement>(null);
  /** Tamanho de cada painel no começo do arraste da divisória. */
  const resizeStart = useRef<{ left: number; right: number; timeline: number } | null>(null);

  function measurePanels() {
    const workspace = workspaceRef.current, center = centerRef.current;
    const left = workspace?.querySelector<HTMLElement>(".dock-column.left")?.offsetWidth ?? 260;
    const right = workspace?.querySelector<HTMLElement>(".dock-column.right")?.offsetWidth ?? 250;
    const timeline = center?.querySelector<HTMLElement>(".timeline-panel")?.offsetHeight ?? 300;
    return { left, right, timeline };
  }
  function resizePanel(which: keyof PanelLayout, delta: number) {
    resizeStart.current ??= measurePanels();
    const start = resizeStart.current;
    const workspaceWidth = workspaceRef.current?.clientWidth ?? 1400;
    const columnHeight = centerRef.current?.clientHeight ?? 700;
    setLayout((current) => ({
      ...current,
      ...(which === "left" ? { left: clampSide("left", start.left + delta, workspaceWidth, current.right ?? start.right) } : {}),
      ...(which === "right" ? { right: clampSide("right", start.right - delta, workspaceWidth, current.left ?? start.left) } : {}),
      ...(which === "timeline" ? { timeline: clampTimeline(start.timeline - delta, columnHeight) } : {}),
    }));
  }
  function finishResize() {
    resizeStart.current = null;
    saveLayout(layoutRef.current);
  }
  function resetPanel(which: keyof PanelLayout) {
    setLayout((current) => { const next = { ...current, [which]: null }; saveLayout(next); return next; });
  }
  const layoutVars = {
    ...(layout.left ? { "--left-w": `${layout.left}px` } : {}),
    ...(layout.right ? { "--right-w": `${layout.right}px` } : {}),
    ...(layout.timeline ? { "--timeline-h": `${layout.timeline}px` } : {}),
  } as CSSProperties;

  /** Onde fica cada painel (Biblioteca, Propriedades): esquerda ou direita, guardado neste computador. */
  const [docks, setDocks] = useState<Docks>(() => loadDocks());
  /** Painel sendo arrastado pelo título: para qual lado e posição ele iria. */
  const [panelDrag, setPanelDrag] = useState<{ id: PanelId; side: keyof Docks | null; index: number } | null>(null);

  /** Lado e posição (em cima/embaixo) sob o ponteiro, dentro da área de trabalho. */
  function dockSpotAt(x: number, y: number, id: PanelId): { side: keyof Docks | null; index: number } {
    const area = workspaceRef.current?.getBoundingClientRect();
    if (!area) return { side: null, index: 0 };
    const side: keyof Docks | null = x < area.left + area.width * 0.35 ? "left" : x > area.right - area.width * 0.35 ? "right" : null;
    if (!side) return { side: null, index: 0 };
    const others = docks[side].filter((panel) => panel !== id);
    return { side, index: others.length && y > area.top + area.height / 2 ? others.length : 0 };
  }

  /** Arrastar um painel pelo título (5 px para começar); soltar à esquerda ou à direita encaixa ali. */
  function beginPanelDrag(event: ReactPointerEvent<HTMLDivElement>, id: PanelId) {
    if (event.button !== 0 || (event.target as Element).closest("button, input, select, textarea, a")) return;
    const startX = event.clientX, startY = event.clientY;
    let floater: HTMLDivElement | null = null;
    let spot: { side: keyof Docks | null; index: number } = { side: null, index: 0 };
    const move = (e: PointerEvent) => {
      if (!floater && Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
      if (!floater) {
        floater = document.createElement("div");
        floater.className = "drag-floater";
        floater.textContent = id === "library" ? "Biblioteca" : "Propriedades";
        document.body.appendChild(floater);
        document.body.classList.add("dragging-media");
      }
      floater.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 10}px)`;
      spot = dockSpotAt(e.clientX, e.clientY, id);
      setPanelDrag({ id, ...spot });
    };
    const stop = (cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (!floater) return;
      floater.remove();
      document.body.classList.remove("dragging-media");
      setPanelDrag(null);
      if (cancelled || !spot.side) return;
      const next = moveDock(docks, id, spot.side, spot.index);
      if (sameDocks(next, docks)) return;
      setDocks(next);
      saveDocks(next);
    };
    const up = () => stop(false);
    const cancel = () => stop(true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  /** Volta os painéis ao lugar e ao tamanho padrão. */
  function resetPanels() {
    setDocks(DEFAULT_DOCKS);
    saveDocks(DEFAULT_DOCKS);
    setLayout({ left: null, right: null, timeline: null });
    saveLayout({ left: null, right: null, timeline: null });
    setNotice("Painéis de volta ao arranjo padrão.");
  }

  /** Edição em cascata (aparar/remover sem deixar buraco), lembrada neste computador. */
  const [ripple, setRipple] = useState(() => localStorage.getItem("sve.ripple") === "1");
  function toggleRipple() {
    setRipple((on) => {
      localStorage.setItem("sve.ripple", on ? "0" : "1");
      setNotice(on ? "Edição em cascata desligada." : "Edição em cascata ligada: aparar ou remover um clipe puxa os seguintes da trilha.");
      return !on;
    });
  }
  /** Fim de um aparo em cascata: o clipe muda e os seguintes da trilha andam junto (um só passo de desfazer). */
  function rippleTrimClip(clipId: string, geometry: ClipGeometry, shift: number, fromStart: boolean) {
    editClips((current) => {
      const target = current.find((clip) => clip.id === clipId);
      if (!target || isLocked(target.trackId)) return current;
      const followers = new Set(rippleFollowers(target, current).map((clip) => clip.id));
      // Aparado pelo começo: os keyframes ficam no mesmo ponto da mídia.
      const updated = current.map((clip) => clip.id === clipId ? { ...(fromStart ? shiftKeys(clip, geometry.duration - clip.duration) : clip), ...geometry } : clip);
      return shiftClips(updated, followers, shift);
    });
  }

  // Assistente de IA (desligado até a pessoa ligar nas Configurações).
  const editorApiRef = useRef<EditorApi | null>(null);
  const [agent] = useState(() => new AgentHost(() => editorApiRef.current!));
  const [agentWanted, setAgentWanted] = useState(() => localStorage.getItem(AGENT_KEY) === "1");
  const [exportRequest, setExportRequest] = useState<ExportRequest | null>(null);
  const { approval } = useAgent(agent);
  const [settingsOpen, setSettingsOpen] = useState<false | "general" | "agent">(false);

  /** Mini-aba aberta no painel Propriedades. */
  const [propsTab, setPropsTab] = useState<PropsTab>("media");

  /** Depois de arrastar uma legenda: aplicar só nela ou em todas? */
  const [captionMoveChoice, setCaptionMoveChoice] = useState<{ captionId: string; x: number; y: number } | null>(null);
  /** Tela inicial ou editor. */
  const [screen, setScreen] = useState<"home" | "editor">("home");
  const [recent, setRecent] = useState<RecentProject[]>(() => loadRecent());
  /** Pergunta "Salvar / Não salvar / Cancelar" pendente e o que fazer depois. */
  const [unsaved, setUnsaved] = useState<{ action: string; run: () => void } | null>(null);
  const [savingBeforeLeave, setSavingBeforeLeave] = useState(false);
  /** Muda para marcar o estado atual como "salvo" (depois de salvar, abrir ou criar). */
  const [cleanToken, setCleanToken] = useState(0);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const { tracks, clips, captions } = timeline;
  const selectedIds = useMemo(() => { const existing = new Set(clips.map((clip) => clip.id)); return selection.filter((id) => existing.has(id)); }, [selection, clips]);
  /** O clipe selecionado, quando é um só: os ajustes de clipe valem para ele. */
  const selectedClipId = selectedIds.length === 1 ? selectedIds[0] : null;
  const markers = timeline.markers ?? NO_MARKERS;
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);
  const markerColorRef = useRef(DEFAULT_MARKER_COLOR);
  // Clipe, legenda ou marcador: um tipo de seleção por vez.
  useEffect(() => { if (selection.length || selectedCaptionId) setSelectedMarkerId(null); }, [selection, selectedCaptionId]);

  // Histórico de edições da timeline (trilhas + clipes). Os refs guardam o valor mais recente
  // para que várias edições no mesmo ciclo (e os atalhos de teclado) não usem estado antigo.
  const [history, setHistory] = useState<History<TimelineState>>(emptyHistory);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const historyRef = useRef(history);
  historyRef.current = history;
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const clipboardRef = useRef<TimelineClip[]>([]);
  /** Última edição "contínua" (arrastar um volume): edições seguidas com a mesma chave viram um só passo de desfazer. */
  const lastMergeRef = useRef<{ key: string; at: number } | null>(null);

  useEffect(() => {
    invoke<string>("app_version").then(setAppVersion).catch(() => undefined);
  }, []);

  const selected = media.find((item) => item.id === selectedId) ?? null;
  const selectedClip = timeline.clips.find((clip) => clip.id === selectedClipId) ?? null;
  const timelineEnd = timelineEndOf(timeline);

  // Alterações não salvas: compara o que vai para o arquivo (sem durações medidas depois).
  const projectKey = useMemo(() => JSON.stringify({
    projectName, ratio, media: media.map(({ id, path, name, kind }) => ({ id, path, name, kind })),
    tracks: timeline.tracks, clips: timeline.clips, captions: timeline.captions, markers: timeline.markers, captionStyle,
  }), [projectName, ratio, media, timeline, captionStyle]);
  useEffect(() => { setSavedKey(projectKey); }, [cleanToken]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Projeto recuperado da cópia de segurança: ainda não foi salvo de verdade. */
  const [forceDirty, setForceDirty] = useState(false);
  const dirty = screen === "editor" && savedKey !== null && (projectKey !== savedKey || forceDirty);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const markClean = () => { setCleanToken((token) => token + 1); setForceDirty(false); };

  // ---- Cópia de segurança (salvamento automático) ---------------------------------
  /** Identificador da cópia deste projeto aberto (cada projeto aberto tem a sua). */
  const [autosaveId, setAutosaveId] = useState<string>(() => newAutosaveId());
  const [lastBackup, setLastBackup] = useState<number | null>(null);
  const [recoveries, setRecoveries] = useState<Recovery[]>([]);
  const removeBackup = (id: string) => { if (inTauri()) void invoke("autosave_remove", { id }).catch(() => undefined); };
  /** Troca de projeto: a cópia do anterior some (ele foi salvo, descartado ou estava sem mudanças). */
  function startBackupSession(id = newAutosaveId()) {
    removeBackup(autosaveId);
    setAutosaveId(id);
    setLastBackup(null);
  }
  const mediaCount = useMemo(() => ({
    video: media.filter((item) => item.kind === "video").length,
    image: media.filter((item) => item.kind === "image").length,
    audio: media.filter((item) => item.kind === "audio").length,
  }), [media]);

  const mediaOf = (mediaId: string) => media.find((item) => item.id === mediaId);
  const hasSource = (clip: TimelineClip) => sourceDurationOf(mediaOf(clip.mediaId)) !== null;
  const isLocked = (trackId: string) => Boolean(timelineRef.current.tracks.find((track) => track.id === trackId)?.locked);

  // ---- Biblioteca ----------------------------------------------------------------
  /** Importa arquivos vindos de um <input type="file"> (sem caminho no disco). */
  function importFiles(files: FileList | File[]) {
    const additions: MediaItem[] = Array.from(files).map((file) => ({
      id: crypto.randomUUID(), file, path: null, url: URL.createObjectURL(file),
      name: file.name, kind: kindOfFile(file), size: file.size, duration: null,
    })).filter((item) => item.kind !== "other");
    if (!additions.length) {
      setNotice("Não encontrei arquivos de vídeo, imagem ou áudio nesse grupo.");
      return;
    }
    setMedia((current) => [...current, ...additions]);
    setSelectedId((current) => current ?? additions[0].id);
    setNotice(`${additions.length} arquivo(s) adicionado(s) à biblioteca.`);
    void loadMediaDurations(additions);
  }

  /** Mede a duração real dos vídeos/áudios e atualiza a biblioteca. */
  async function loadMediaDurations(items: MediaItem[]) {
    const results = await Promise.all(items.map((item) => item.missing ? Promise.resolve(null) : probeMediaDuration(item.url, item.kind)));
    const durations = new Map<string, number>();
    items.forEach((item, index) => { const value = results[index]; if (value !== null) durations.set(item.id, roundTime(value)); });
    if (durations.size) setMedia((current) => current.map((entry) => durations.has(entry.id) ? { ...entry, duration: durations.get(entry.id) } : entry));
    return durations;
  }

  /** Adiciona arquivos do disco à biblioteca, pulando os que já estão nela. Retorna os que entraram. */
  async function importPaths(paths: string[], waitDurations = false) {
    const known = new Set(media.map((item) => item.path?.toLowerCase()).filter(Boolean));
    const fresh = paths.filter((path) => !known.has(path.toLowerCase()));
    const repeated = paths.length - fresh.length;
    if (!fresh.length) {
      setNotice(repeated ? "Esses arquivos já estão na biblioteca." : "Nenhum arquivo de mídia compatível encontrado.");
      return [] as MediaItem[];
    }
    const info = await invoke<FileInfo[]>("media_file_info", { paths: fresh });
    const additions: MediaItem[] = fresh.map((mediaPath, index) => {
      const name = fileNameOf(mediaPath);
      return { id: crypto.randomUUID(), file: null, path: mediaPath, url: convertFileSrc(mediaPath), name, kind: kindFromFileName(name),
        size: info[index]?.size ?? 0, missing: !info[index]?.exists, duration: null };
    }).filter((item) => item.kind !== "other");
    if (!additions.length) { setNotice("Nenhum arquivo de mídia compatível selecionado."); return additions; }
    setMedia((current) => [...current, ...additions]);
    setSelectedId((current) => current ?? additions[0].id);
    setNotice(`${additions.length} arquivo(s) importado(s)${repeated ? `; ${repeated} já estava(m) na biblioteca e foi(ram) ignorado(s)` : ""}.`);
    const measuring = loadMediaDurations(additions);
    if (waitDurations) await measuring;
    return additions;
  }

  async function importMediaFromDisk() {
    try {
      const paths = await open({ multiple: true, title: "Importar mídia", filters: [{ name: "Mídia", extensions: MEDIA_EXTENSIONS }] });
      if (!paths || typeof paths === "string") return;
      await importPaths(paths);
    } catch (error) { setNotice("Erro ao importar mídia: " + String(error)); }
  }

  /** Importa todos os arquivos de mídia de uma pasta e abre a montagem automática. */
  async function importFolder() {
    try {
      const folder = await open({ directory: true, multiple: false, title: "Importar pasta de mídia" });
      if (!folder || Array.isArray(folder)) return;
      const paths = await invoke<string[]>("list_media_files", { folder });
      if (!paths.length) { setNotice("Essa pasta não tem arquivos de vídeo, imagem ou áudio."); return; }
      await importPaths(paths);
      setAssemblyOpen(true);
    } catch (error) { setNotice("Erro ao importar a pasta: " + String(error)); }
  }

  async function relinkMedia(item: MediaItem) {
    try {
      const selectedPath = await open({ multiple: false, title: "Localizar arquivo: " + item.name });
      if (!selectedPath || Array.isArray(selectedPath)) return;
      const info = await invoke<FileInfo[]>("media_file_info", { paths: [selectedPath] });
      if (!info[0]?.exists) { setNotice("O arquivo selecionado não foi encontrado."); return; }
      const relinked: MediaItem = { ...item, file: null, path: selectedPath, url: convertFileSrc(selectedPath), name: fileNameOf(selectedPath), size: info[0].size, missing: false };
      setMedia((current) => current.map((entry) => entry.id === item.id ? relinked : entry));
      setNotice("Arquivo relinkado com sucesso.");
      void loadMediaDurations([relinked]);
    } catch (error) { setNotice("Não foi possível relinkar: " + String(error)); }
  }

  function removeMedia(item: MediaItem) {
    if (item.url.startsWith("blob:")) URL.revokeObjectURL(item.url);
    const selectedClip = clips.find((clip) => clip.id === selectedClipId);
    // Tira os clipes dessa mídia da timeline e também do histórico (não há como desfazer para uma mídia removida).
    const withoutMedia = (state: TimelineState): TimelineState => ({ ...state, clips: state.clips.filter((clip) => clip.mediaId !== item.id) });
    setTimelineNow(withoutMedia(timelineRef.current));
    applyHistory(mapHistory(historyRef.current, withoutMedia));
    setMedia((current) => current.filter((entry) => entry.id !== item.id));
    clipboardRef.current = clipboardRef.current.filter((clip) => clip.mediaId !== item.id);
    if (selectedId === item.id) setSelectedId(null);
    if (selectedClip?.mediaId === item.id) setSelectedClipId(null);
    setNotice("Arquivo removido da biblioteca e da timeline.");
  }

  function selectLibraryItem(item: MediaItem) {
    setSelectedId(item.id);
    setPlaying(false);
    setPreviewMode("source");
  }

  // ---- Preview da mídia (modo "Mídia") --------------------------------------------
  function togglePreviewPlayback() {
    const video = previewVideoRef.current;
    if (!video) { setNotice("Selecione um vídeo para usar os controles de reprodução."); return; }
    if (video.paused) video.play().catch((error) => setNotice("Não foi possível reproduzir: " + String(error)));
    else video.pause();
  }

  function seekPreview(value: number) {
    const video = previewVideoRef.current;
    if (!video) return;
    video.currentTime = value;
    setPreviewTime(value);
  }

  // ---- Reprodução da timeline (modo "Timeline") -----------------------------------
  const timelineEndRef = useRef(timelineEnd);
  timelineEndRef.current = timelineEnd;
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const next = playheadRef.current + (now - last) / 1000;
      last = now;
      if (next >= timelineEndRef.current) {
        playheadRef.current = roundTime(timelineEndRef.current);
        setPlayhead(playheadRef.current);
        setPlaying(false);
        return;
      }
      playheadRef.current = next;
      setPlayhead(next);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  function togglePlay() {
    setPreviewMode("program");
    previewVideoRef.current?.pause();
    if (playing) { setPlaying(false); setPlayhead(roundTime(playheadRef.current)); return; }
    if (!timelineEnd) { setNotice("Adicione clipes à timeline para reproduzir."); return; }
    if (playheadRef.current >= timelineEnd - 0.05) setPlayhead(0);
    setPlaying(true);
  }

  function movePlayhead(seconds: number) {
    setPreviewMode("program");
    setPlayhead(seconds);
  }

  // ---- Edição da timeline (com histórico) -----------------------------------------
  function setTimelineNow(next: TimelineState) {
    timelineRef.current = next;
    setTimeline(next);
  }

  function applyHistory(next: History<TimelineState>) {
    historyRef.current = next;
    setHistory(next);
  }

  /** Toda edição da timeline passa por aqui para poder ser desfeita. */
  function editTimeline(updater: (current: TimelineState) => TimelineState, mergeKey?: string) {
    const current = timelineRef.current;
    const next = updater(current);
    if (next === current) return;
    const now = Date.now();
    const last = lastMergeRef.current;
    const merge = Boolean(mergeKey && last && last.key === mergeKey && now - last.at < 1500 && historyRef.current.past.length);
    if (!merge) applyHistory(record(historyRef.current, current));
    lastMergeRef.current = mergeKey ? { key: mergeKey, at: now } : null;
    setTimelineNow(next);
  }

  function editClips(updater: (current: TimelineClip[]) => TimelineClip[], mergeKey?: string) {
    editTimeline((state) => {
      const next = updater(state.clips);
      return next === state.clips ? state : { ...state, clips: next };
    }, mergeKey);
  }

  function undoEdit() {
    const result = undo(historyRef.current, timelineRef.current);
    if (!result) { setNotice("Nada para desfazer."); return; }
    applyHistory(result.history);
    setTimelineNow(result.present);
    setNotice("Edição desfeita.");
  }

  function redoEdit() {
    const result = redo(historyRef.current, timelineRef.current);
    if (!result) { setNotice("Nada para refazer."); return; }
    applyHistory(result.history);
    setTimelineNow(result.present);
    setNotice("Edição refeita.");
  }

  function selectTimelineClip(clip: TimelineClip | null) {
    if (!clip) { setSelectedClipId(null); setSelectedMarkerId(null); return; }
    setSelectedCaptionId(null);
    const item = mediaOf(clip.mediaId);
    if (!item && !clip.text) return;
    if (item) setSelectedId(item.id);
    setSelectedClipId(clip.id);
    setPreviewMode("program");
  }

  /** Seleção múltipla (Ctrl/Shift + clique, retângulo, Ctrl+A). */
  function selectTimelineClips(ids: string[]) {
    if (ids.length === 1) { selectTimelineClip(timelineRef.current.clips.find((clip) => clip.id === ids[0]) ?? null); return; }
    setSelection(ids);
    if (ids.length) { setSelectedCaptionId(null); setPreviewMode("program"); }
  }

  function selectAllClips() {
    const ids = timelineRef.current.clips.filter((clip) => !isLocked(clip.trackId)).map((clip) => clip.id);
    selectTimelineClips(ids);
    setNotice(ids.length ? `${ids.length} clipe(s) selecionado(s).` : "Não há clipes em trilhas destravadas.");
  }

  function addToTimeline(item: MediaItem) {
    const track = firstTrackFor(timelineRef.current.tracks, trackKindFor(item.kind));
    if (!track) { setNotice(`Todas as trilhas de ${item.kind === "audio" ? "áudio" : "vídeo"} estão travadas.`); return; }
    const knownDuration = sourceDurationOf(item);
    const duration = roundTime(knownDuration ?? appSettings().imageDuration);
    const start = roundTime(trackEnd(timelineRef.current.clips, track.id));
    const clipId = crypto.randomUUID();
    editClips((current) => [...current, { id: clipId, mediaId: item.id, trackId: track.id, start, duration, inPoint: 0 }]);
    setSelectedClipId(clipId);
    setPreviewMode("program");
    setNotice(knownDuration
      ? `“${item.name}” foi colocado na timeline com a duração real: ${formatSeconds(duration)}s.`
      : `“${item.name}” foi colocado na timeline. Duração inicial: ${formatSeconds(duration)}s.`);
  }

  /**
   * Sobreposição: no playhead, numa trilha por cima do que aparece ali (cria uma se precisar),
   * já menor e centralizada, para arrastar no preview.
   */
  function addAsOverlay(item: MediaItem) {
    if (item.kind === "audio") return;
    const duration = roundTime(sourceDurationOf(item) ?? appSettings().imageDuration);
    const start = roundTime(playheadRef.current);
    const clipId = crypto.randomUUID();
    let created = false;
    editTimeline((state) => {
      let trackId = overlayTrack(state.tracks, state.clips, start, start + duration);
      let tracks = state.tracks;
      if (!trackId) { const track = newTrack("video"); tracks = [...tracks, track]; trackId = track.id; created = true; }
      return { ...state, tracks, clips: [...state.clips, { id: clipId, mediaId: item.id, trackId, start, duration, inPoint: 0,
        placement: { x: 0, y: 0, scale: 0.5, rotation: 0 } }] };
    });
    setSelectedClipId(clipId);
    setSelectedCaptionId(null);
    setPlaying(false);
    setPreviewMode("program");
    setNotice(`“${item.name}” entrou como sobreposição no playhead${created ? ", numa trilha nova" : ""}. Arraste no preview para posicionar.`);
  }

  /**
   * Mídia arrastada até a timeline: entra na trilha e no instante em que foi solta (sobrescreve o que estiver embaixo).
   * `target` = id da trilha, ou "video"/"audio" para criar uma trilha nova. Retorna a trilha usada (null = não coube).
   */
  function dropMediaItem(item: MediaItem, target: string | TrackKind, start: number, knownDuration?: number): string | null {
    if (item.missing) return null;
    const kind = trackKindFor(item.kind);
    const duration = roundTime(knownDuration ?? sourceDurationOf(item) ?? appSettings().imageDuration);
    const clipId = crypto.randomUUID();
    let usedTrack: string | null = null;
    editTimeline((state) => {
      let tracks = state.tracks;
      let trackId: string;
      if (target === "video" || target === "audio") {
        if (target !== kind) return state;
        const track = newTrack(kind);
        tracks = [...tracks, track];
        trackId = track.id;
      } else {
        const track = tracks.find((entry) => entry.id === target);
        if (!track || track.locked || track.kind !== kind) return state;
        trackId = track.id;
      }
      usedTrack = trackId;
      return { ...state, tracks, clips: placeClip(state.clips, { id: clipId, mediaId: item.id, trackId, start: roundTime(Math.max(0, start)), duration, inPoint: 0 }) };
    });
    if (!usedTrack) return null;
    setSelectedClipId(clipId);
    setSelectedCaptionId(null);
    setPreviewMode("program");
    setNotice(`“${item.name}” colocado na timeline em ${formatTimecode(start)}.`);
    return usedTrack;
  }

  function dropMedia(mediaId: string, target: string | TrackKind, start: number) {
    const item = media.find((entry) => entry.id === mediaId);
    if (item) dropMediaItem(item, target, start);
  }

  const dragPayloadOf = (item: MediaItem): DragPayload =>
    ({ name: item.name, kind: trackKindFor(item.kind), duration: roundTime(sourceDurationOf(item) ?? appSettings().imageDuration) });

  /** Arrastar da biblioteca (com o mouse): depois de 5 px vira arraste; ao soltar na timeline, entra ali. */
  function beginLibraryDrag(event: ReactPointerEvent<HTMLDivElement>, item: MediaItem) {
    if (event.button !== 0 || item.missing) return;
    const startX = event.clientX, startY = event.clientY;
    const payload = dragPayloadOf(item);
    let floater: HTMLDivElement | null = null;
    const move = (e: PointerEvent) => {
      if (!floater && Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
      if (!floater) {
        floater = document.createElement("div");
        floater.className = "drag-floater";
        floater.textContent = item.name;
        document.body.appendChild(floater);
        document.body.classList.add("dragging-media");
      }
      floater.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 10}px)`;
      moveDrag(payload, e.clientX, e.clientY);
    };
    const stop = (e: PointerEvent, cancelled: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape);
      if (!floater) return;
      floater.remove();
      document.body.classList.remove("dragging-media");
      const spot = cancelled ? null : resolveDrop(e.clientX, e.clientY, payload);
      endDrag();
      // O clique que vem logo depois do arraste não deve selecionar nada.
      const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      if (spot) dropMediaItem(item, spot.target, spot.start);
    };
    const up = (e: PointerEvent) => stop(e, false);
    const cancel = (e: PointerEvent) => stop(e, true);
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") stop(new PointerEvent("pointercancel"), true); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
  }

  /**
   * Arquivos arrastados das pastas do computador: entram na biblioteca; se soltos na timeline,
   * também vão para lá, um depois do outro, a partir do ponto onde foram soltos. Pastas: os arquivos de mídia de dentro.
   */
  async function dropFiles(paths: string[], spot: DropSpot | null) {
    const expanded: string[] = [];
    for (const path of paths) {
      if (kindFromFileName(fileNameOf(path)) !== "other") expanded.push(path);
      else {
        try { expanded.push(...await invoke<string[]>("list_media_files", { folder: path })); } catch { /* não é pasta nem mídia */ }
      }
    }
    if (!expanded.length) { setNotice("Nenhum arquivo de vídeo, imagem ou áudio entre os que foram soltos."); return; }
    const additions = await importPaths(expanded);
    if (!spot) return;
    const durations = await loadMediaDurations(additions);
    const byPath = new Map([...media, ...additions].filter((item) => item.path).map((item) => [item.path!.toLowerCase(), item]));
    const spotKind: TrackKind | undefined = spot.target === "video" || spot.target === "audio" ? spot.target
      : timelineRef.current.tracks.find((track) => track.id === spot.target)?.kind;
    let target = spot.target, start = spot.start, placed = 0, skipped = 0;
    for (const path of expanded) {
      const item = byPath.get(path.toLowerCase());
      if (!item || item.missing) continue;
      if (trackKindFor(item.kind) !== spotKind) { skipped++; continue; }
      const duration = item.kind === "image" ? appSettings().imageDuration : durations.get(item.id) ?? item.duration ?? appSettings().imageDuration;
      const used = dropMediaItem(item, target, start, duration);
      if (!used) continue;
      target = used;
      start = roundTime(start + duration);
      placed++;
    }
    if (placed > 1 || skipped) setNotice(`${placed} arquivo(s) colocado(s) na timeline${skipped ? `; ${skipped} de outro tipo ficaram só na biblioteca` : ""}.`);
  }
  const dropFilesRef = useRef(dropFiles);
  dropFilesRef.current = dropFiles;
  const screenRef = useRef(screen);
  screenRef.current = screen;

  // Arrastar arquivos do Windows para dentro da janela (o Tauri informa os caminhos e a posição).
  const [filesOver, setFilesOver] = useState(false);
  useEffect(() => {
    if (!inTauri()) return;
    let payload: DragPayload | null = null;
    const off = getCurrentWebview().onDragDropEvent((event) => {
      const data = event.payload;
      const ratio = window.devicePixelRatio || 1;
      if (data.type === "enter") {
        const first = data.paths.find((path) => kindFromFileName(fileNameOf(path)) !== "other") ?? data.paths[0];
        const kind = first ? kindFromFileName(fileNameOf(first)) : "other";
        payload = { name: `${first ? fileNameOf(first) : "arquivos"}${data.paths.length > 1 ? ` +${data.paths.length - 1}` : ""}`,
          kind: kind === "audio" ? "audio" : "video", duration: appSettings().imageDuration };
      }
      if (data.type === "enter" || data.type === "over") {
        setFilesOver(true);
        if (payload && screenRef.current === "editor") moveDrag(payload, data.position.x / ratio, data.position.y / ratio);
      } else if (data.type === "drop") {
        const spot = payload && screenRef.current === "editor" ? resolveDrop(data.position.x / ratio, data.position.y / ratio, payload) : null;
        endDrag();
        setFilesOver(false);
        payload = null;
        if (screenRef.current !== "editor") { setNotice("Crie ou abra um projeto e solte os arquivos nele."); return; }
        void dropFilesRef.current(data.paths, spot);
      } else {
        endDrag();
        setFilesOver(false);
        payload = null;
      }
    });
    return () => { void off.then((unlisten) => unlisten()); };
  }, []);

  /** Muda posição/duração sem sobrescrever (aparas e o campo de duração já respeitam os vizinhos). */
  function updateClip(clipId: string, change: Partial<ClipGeometry>) {
    editClips((current) => {
      const target = current.find((clip) => clip.id === clipId);
      if (!target || isLocked(target.trackId)) return current;
      // Aparado pelo começo (o fim fica onde está): os keyframes ficam no mesmo ponto da mídia.
      const cut = change.start !== undefined && change.duration !== undefined && Math.abs(change.start + change.duration - target.start - target.duration) < 1e-3 ? target.start - change.start : 0;
      const merged = { ...shiftKeys(target, cut), ...change };
      if (merged.start === target.start && merged.duration === target.duration && merged.inPoint === target.inPoint) return current;
      return current.map((clip) => clip.id === clipId ? merged : clip);
    });
  }

  /** Volume e fades do clipe. Arrastar o volume vira um só passo de desfazer. */
  function updateClipAudio(clipId: string, change: ClipAudio) {
    editTimeline((state) => {
      const target = state.clips.find((clip) => clip.id === clipId);
      if (!target || isLocked(target.trackId)) return state;
      const next: TimelineClip = { ...target };
      if (change.volume !== undefined) next.volume = Math.round(Math.min(1, Math.max(0, change.volume)) * 100) / 100;
      if (change.fadeIn !== undefined) next.fadeIn = clampFade(target, "fadeIn", change.fadeIn);
      if (change.fadeOut !== undefined) next.fadeOut = clampFade(target, "fadeOut", change.fadeOut);
      if (next.volume === 1) delete next.volume;
      if (!next.fadeIn) delete next.fadeIn;
      if (!next.fadeOut) delete next.fadeOut;
      if (next.volume === target.volume && next.fadeIn === target.fadeIn && next.fadeOut === target.fadeOut) return state;
      return { ...state, clips: state.clips.map((clip) => clip.id === clipId ? next : clip) };
    }, change.volume !== undefined ? `volume:${clipId}` : undefined);
  }

  /** Trilha de voz (ou não): enquanto ela fala, as outras abaixam. Mexer nos controles vira um só passo de desfazer. */
  function setTrackDucking(trackId: string, ducking: TrackDucking | null) {
    editTimeline((state) => ({ ...state, tracks: state.tracks.map((track) => {
      if (track.id !== trackId) return track;
      const next = { ...track };
      if (ducking) next.ducking = ducking; else delete next.ducking;
      return next;
    }) }), ducking ? `ducking:${trackId}` : undefined);
  }

  /**
   * Separar o áudio: o som do vídeo vira um clipe de áudio (mesmo trecho, tempo, velocidade e fades) numa trilha
   * de áudio livre naquele trecho (ou numa nova), e o vídeo fica mudo. Um só passo de desfazer.
   */
  function detachAudio(clipId: string) {
    const clip = timelineRef.current.clips.find((entry) => entry.id === clipId);
    if (!clip || isLocked(clip.trackId) || mediaOf(clip.mediaId)?.kind !== "video") return;
    const audioId = crypto.randomUUID();
    let created = false;
    editTimeline((state) => {
      const end = clip.start + clip.duration;
      const free = state.tracks.find((track) => track.kind === "audio" && !track.locked
        && !state.clips.some((other) => other.trackId === track.id && other.start < end - 1e-6 && other.start + other.duration > clip.start + 1e-6));
      let tracks = state.tracks;
      let trackId = free?.id;
      if (!trackId) { const track = newTrack("audio"); tracks = [...tracks, track]; trackId = track.id; created = true; }
      const sound: TimelineClip = { id: audioId, mediaId: clip.mediaId, trackId, start: clip.start, duration: clip.duration, inPoint: clip.inPoint,
        ...(clip.group ? { group: clip.group } : {}),
        ...(clip.speed ? { speed: clip.speed } : {}), ...(clip.volume !== undefined ? { volume: clip.volume } : {}), ...(clip.voice ? { voice: clip.voice } : {}),
        ...(clip.fadeIn ? { fadeIn: clip.fadeIn } : {}), ...(clip.fadeOut ? { fadeOut: clip.fadeOut } : {}),
        ...(clip.keys?.volume ? { keys: { volume: clip.keys.volume } } : {}) };
      const muted = state.clips.map((entry) => {
        if (entry.id !== clipId) return entry;
        const { fadeIn: _in, fadeOut: _out, voice: _voice, keys, ...rest } = entry;
        const { volume: _volume, ...others } = keys ?? {};
        return { ...rest, ...(Object.keys(others).length ? { keys: others } : {}), volume: 0 };
      });
      return { ...state, tracks, clips: [...muted, sound] };
    });
    setSelectedClipId(audioId);
    setNotice(`Áudio separado${created ? " numa trilha nova" : ""}: agora o som é um clipe próprio e o vídeo ficou mudo. Ctrl+Z desfaz.`);
  }

  /** Velocidade de um vídeo ou GIF (o mesmo trecho da mídia fica mais curto ou mais longo). */
  function setClipSpeed(clipId: string, speed: number) {
    const clip = timelineRef.current.clips.find((entry) => entry.id === clipId);
    if (!clip || isLocked(clip.trackId)) return;
    let limited = false;
    editClips((current) => {
      const result = changeClipSpeed(clipId, current, speed, sourceDurationOf(mediaOf(clip.mediaId)), ripple);
      limited = result.limited;
      return result.clips;
    });
    setNotice(`Velocidade ${String(speed).replace(".", ",")}×${limited ? ". O clipe parou no próximo e ficou com menos mídia: ligue a edição em cascata (R) para empurrar os seguintes." : "."}`);
  }

  /** Altura de uma trilha (ou de todas, com `trackId` null). Arrastar a borda vira um só passo de desfazer. */
  function setTrackHeight(trackId: string | null, height: number, gesture?: string) {
    const clean = clampTrackHeight(height);
    editTimeline((state) => {
      let changed = false;
      const tracks = state.tracks.map((track) => {
        if (trackId && track.id !== trackId) return track;
        if (trackHeight(track) === clean) return track;
        changed = true;
        const next = { ...track };
        if (clean === DEFAULT_TRACK_HEIGHT) delete next.height; else next.height = clean;
        return next;
      });
      return changed ? { ...state, tracks } : state;
    }, gesture ? `track-height:${gesture}` : undefined);
  }

  function setTrackVolume(trackId: string, volume: number) {
    const level = Math.round(Math.min(1, Math.max(0, volume)) * 100) / 100;
    editTimeline((state) => {
      const track = state.tracks.find((entry) => entry.id === trackId);
      if (!track || (track.volume ?? 1) === level) return state;
      return { ...state, tracks: state.tracks.map((entry) => {
        if (entry.id !== trackId) return entry;
        const { volume: _old, ...rest } = entry;
        return level === 1 ? rest : { ...rest, volume: level };
      }) };
    }, `track-volume:${trackId}`);
    setNotice(`Volume da trilha: ${formatPercent(level)}.`);
  }

  /** Clique numa legenda do preview: seleciona, pausa e põe o cursor no texto para editar. */
  function editCaptionFromPreview(captionId: string) {
    setPlaying(false);
    setSelectedCaptionId(captionId);
    setSelectedClipId(null);
    setPropsTab("captions");
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const field = document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Texto da legenda']");
      if (field) { field.focus(); field.select(); field.scrollIntoView({ block: "nearest" }); }
    }));
  }

  /** Enquadramento e movimento do clipe. Arrastar a intensidade vira um só passo de desfazer. */
  function updateClipEffects(clipId: string, change: EffectsChange) {
    editClips((current) => {
      const target = current.find((clip) => clip.id === clipId);
      if (!target || isLocked(target.trackId)) return current;
      const next: TimelineClip = { ...target };
      if (change.fit !== undefined) { if (change.fit === "contain") delete next.fit; else next.fit = change.fit; }
      if (change.motion !== undefined) { if (change.motion) next.motion = change.motion; else delete next.motion; }
      if (change.transition !== undefined) { if (change.transition) next.transition = change.transition; else delete next.transition; }
      if (change.color !== undefined) { if (change.color) next.color = change.color; else delete next.color; }
      if (change.blend !== undefined) { if (change.blend) next.blend = change.blend; else delete next.blend; }
      if (change.blur !== undefined) { if (change.blur) next.blur = change.blur; else delete next.blur; }
      if (change.backdrop !== undefined) { if (change.backdrop) next.backdrop = change.backdrop; else delete next.backdrop; }
      if (change.lut !== undefined) { if (change.lut) next.lut = change.lut; else delete next.lut; }
      if (change.loop !== undefined) { if (change.loop) next.loop = change.loop; else delete next.loop; }
      if (change.chroma !== undefined) { if (change.chroma) next.chroma = change.chroma; else delete next.chroma; }
      if (change.matte !== undefined) { if (change.matte) next.matte = change.matte; else delete next.matte; }
      if (change.crop !== undefined) { if (change.crop) next.crop = change.crop; else delete next.crop; }
      for (const which of ["animIn", "animOut"] as const) {
        const value = change[which];
        if (value !== undefined) { if (value) next[which] = value; else delete next[which]; }
      }
      if (JSON.stringify(next) === JSON.stringify(target)) return current;
      return current.map((clip) => clip.id === clipId ? next : clip);
    }, change.motion ? `motion:${clipId}:${change.motion.preset}`
      : change.animIn ? `anim-in:${clipId}:${change.animIn.type}`
      : change.animOut ? `anim-out:${clipId}:${change.animOut.type}`
      : change.transition ? `transition:${clipId}:${change.transition.type}`
      : change.color ? `color:${clipId}`
      : change.blur !== undefined ? `blur:${clipId}`
      : change.backdrop && !change.fit && timelineRef.current.clips.find((clip) => clip.id === clipId)?.backdrop ? `backdrop:${clipId}`
      : change.lut ? `lut:${clipId}:${change.lut.path}`
      : change.loop ? `loop:${clipId}:${change.loop.type}`
      : change.matte && timelineRef.current.clips.find((clip) => clip.id === clipId)?.matte ? `matte:${clipId}`
      : change.chroma ? `chroma:${clipId}` : undefined);
  }

  // ---- Zoom e guias do preview --------------------------------------------------
  const [previewZoom, setPreviewZoom] = useState(1);
  const [guides, setGuides] = useState<PreviewGuides>(loadGuides);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const updateGuides = (next: PreviewGuides) => { setGuides(next); saveGuides(next); };
  // Área disponível para o quadro (o zoom 1 cabe nela).
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const style = getComputedStyle(stage);
      setStageSize({ width: stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        height: stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [screen]);
  const canvasSize = previewSize(stageSize, aspectOf(ratio), previewZoom);
  // Fecha o menu de guias ao clicar fora dele.
  useEffect(() => {
    if (!guidesOpen) return;
    const close = (event: PointerEvent) => { if (!(event.target as HTMLElement).closest(".guides-menu")) setGuidesOpen(false); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [guidesOpen]);

  // ---- Preview ampliado / em tela cheia ---------------------------------------------
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [osFullscreen, setOsFullscreen] = useState(false);

  /** Liga/desliga a tela cheia do computador (no app, a janela inteira; no navegador, a página). */
  async function setFullscreen(on: boolean) {
    try {
      if (inTauri()) await getCurrentWindow().setFullscreen(on);
      else if (on) await document.documentElement.requestFullscreen?.();
      else if (document.fullscreenElement) await document.exitFullscreen();
      setOsFullscreen(on);
    } catch (error) {
      setNotice(`Não foi possível ${on ? "entrar na" : "sair da"} tela cheia: ${error}`);
    }
  }

  /** F: preview em tela cheia (amplia e põe a janela em tela cheia); de novo, volta. */
  async function toggleFullscreenPreview() {
    if (previewExpanded) { await exitExpandedPreview(); return; }
    setPreviewMode("program");
    setPreviewExpanded(true);
    await setFullscreen(true);
  }

  async function exitExpandedPreview() {
    if (osFullscreen) await setFullscreen(false);
    setPreviewExpanded(false);
  }

  // Saiu da tela cheia por fora (F11 do navegador, Esc do sistema): acompanha.
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement && !inTauri()) setOsFullscreen(false); };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // ---- Preview em janela separada ------------------------------------------------
  const [previewWindowOpen, setPreviewWindowOpen] = useState(false);

  async function togglePreviewWindow() {
    const existing = await WebviewWindow.getByLabel(PREVIEW_LABEL);
    if (existing) { await existing.destroy(); setPreviewWindowOpen(false); return; }
    const created = new WebviewWindow(PREVIEW_LABEL, {
      url: `index.html?${PREVIEW_QUERY}`, title: "Preview — Social Video Editor",
      width: aspectOf(ratio) < 1 ? 480 : 960, height: aspectOf(ratio) < 1 ? 860 : 560, minWidth: 240, minHeight: 200,
    });
    void created.once("tauri://error", (event) => { setPreviewWindowOpen(false); setNotice(`Não foi possível abrir a janela do preview: ${JSON.stringify(event.payload)}`); });
    setPreviewWindowOpen(true);
    setNotice("Preview aberto numa janela separada. Arraste-a para outro monitor; duplo clique nela = tela cheia.");
  }

  const previewProject = (): PreviewProject => ({ media: shareMedia(media), tracks, clips, captions, captionStyle, ratio, projectName, selectedClipId, selectedCaptionId });
  const previewTransport = (): PreviewTransport => ({ playhead: playheadRef.current, playing, at: Date.now(), end: timelineEndRef.current });

  // A janela do preview avisa quando abre (manda tudo) e quando fecha.
  const previewSendRef = useRef(() => undefined as void);
  previewSendRef.current = () => {
    void emitTo(PREVIEW_LABEL, EVENT_STATE, previewProject());
    void emitTo(PREVIEW_LABEL, EVENT_TRANSPORT, previewTransport());
  };
  useEffect(() => {
    if (!inTauri()) return;
    const offReady = listen(EVENT_READY, () => { setPreviewWindowOpen(true); previewSendRef.current(); });
    const offClosed = listen(EVENT_CLOSED, () => setPreviewWindowOpen(false));
    const offEdit = listen<PreviewEdit>(EVENT_EDIT, (event) => previewEditRef.current(event.payload));
    return () => { void offReady.then((f) => f()); void offClosed.then((f) => f()); void offEdit.then((f) => f()); };
  }, []);
  // Edição feita na janela do preview: aplica aqui (com desfazer), como se fosse no preview principal.
  const previewEditRef = useRef<(edit: PreviewEdit) => void>(() => undefined);
  previewEditRef.current = (edit) => {
    if (edit.type === "select") selectClipFromPreview(edit.clipId);
    else if (edit.type === "place") updatePlacement(edit.clipId, edit.placement, edit.gesture);
    else if (edit.type === "caption-select") editCaptionFromPreview(edit.captionId);
    else if (edit.type === "caption-move") moveCaptionInPreview(edit.captionId, edit.x, edit.y, edit.gesture);
    else if (edit.type === "caption-all") moveAllCaptionsToPoint(edit.x, edit.y);
  };
  // Projeto (ou seleção) mudou: manda de novo.
  useEffect(() => {
    if (previewWindowOpen) void emitTo(PREVIEW_LABEL, EVENT_STATE, previewProject());
  }, [previewWindowOpen, media, tracks, clips, captions, captionStyle, ratio, selectedClipId, selectedCaptionId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Posição: ao tocar/pausar e ao mover o playhead; tocando, uma correção a cada meio segundo.
  useEffect(() => {
    if (!previewWindowOpen) return;
    void emitTo(PREVIEW_LABEL, EVENT_TRANSPORT, previewTransport());
    if (!playing) return;
    const timer = setInterval(() => void emitTo(PREVIEW_LABEL, EVENT_TRANSPORT, previewTransport()), 500);
    return () => clearInterval(timer);
  }, [previewWindowOpen, playing, playing ? 0 : playhead]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Editor de corte (janela separada; no navegador, por cima do editor) ----------
  const [cropTarget, setCropTarget] = useState<CropTarget | null>(null);
  const pendingCropRef = useRef<CropTarget | null>(null);

  function cropTargetOf(clipId: string): CropTarget | null {
    const clip = timelineRef.current.clips.find((entry) => entry.id === clipId);
    const item = clip ? mediaOf(clip.mediaId) : undefined;
    if (!clip || !item || item.missing || clip.text || (item.kind !== "image" && item.kind !== "video")) return null;
    return { clipId, name: item.name, url: item.url, kind: item.kind, crop: clip.crop ?? null, projectRatio: ratio,
      ...(item.kind === "video" ? { range: { start: clip.inPoint, end: clip.inPoint + clip.duration * clipSpeed(clip) } } : {}) };
  }

  async function openCropEditor(clipId: string) {
    const target = cropTargetOf(clipId);
    if (!target) { setNotice("Selecione um clipe de imagem ou vídeo para cortar."); return; }
    if (!inTauri()) { setCropTarget(target); return; }
    const existing = await WebviewWindow.getByLabel(CROP_LABEL);
    if (existing) { await existing.setFocus(); void emitTo(CROP_LABEL, EVENT_CROP_OPEN, target); return; }
    pendingCropRef.current = target;
    const created = new WebviewWindow(CROP_LABEL, { url: `index.html?${CROP_QUERY}`, title: "Cortar — Social Video Editor", width: 1100, height: 760, minWidth: 520, minHeight: 420 });
    void created.once("tauri://error", (event) => setNotice(`Não foi possível abrir o editor de corte: ${JSON.stringify(event.payload)}`));
  }

  function applyCrop(clipId: string, crop: ClipCrop | null) {
    editClips((current) => current.map((clip) => {
      if (clip.id !== clipId || isLocked(clip.trackId)) return clip;
      const next = { ...clip };
      if (crop) next.crop = crop; else delete next.crop;
      return next;
    }));
    setNotice(crop ? "Corte aplicado. Ctrl+Z desfaz." : "O clipe voltou a mostrar a mídia inteira.");
  }
  const applyCropRef = useRef(applyCrop);
  applyCropRef.current = applyCrop;
  useEffect(() => {
    if (!inTauri()) return;
    const offReady = listen(EVENT_CROP_READY, () => { if (pendingCropRef.current) { void emitTo(CROP_LABEL, EVENT_CROP_OPEN, pendingCropRef.current); pendingCropRef.current = null; } });
    const offApply = listen<CropApply>(EVENT_CROP_APPLY, (event) => applyCropRef.current(event.payload.clipId, event.payload.crop));
    return () => { void offReady.then((f) => f()); void offApply.then((f) => f()); };
  }, []);

  // ---- Narração gravada no editor ------------------------------------------------
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordingSilent, setRecordingSilent] = useState(false);

  /** Começa a tocar a timeline no playhead para narrar em cima. */
  function beginRecording(muteProject: boolean) {
    const start = roundTime(playheadRef.current);
    setPreviewMode("program");
    setRecordingSilent(muteProject);
    if (timelineEndRef.current > start + 0.05) setPlaying(true);
    return start;
  }

  function abortRecording() {
    setPlaying(false);
    setRecordingSilent(false);
    setNotice("Gravação descartada.");
  }

  /** Salva a gravação num WAV novo e coloca numa trilha de áudio livre a partir de onde começou. */
  async function finishRecording(samples: Float32Array, sampleRate: number, start: number, options: RecordOptions) {
    setPlaying(false);
    setRecordingSilent(false);
    const duration = roundTime(samples.length / sampleRate);
    if (duration < 0.2) { setNotice("A gravação ficou curta demais e foi descartada."); return; }
    const wav = encodeWav(samples, sampleRate);
    const name = recordingFileName();
    let item: MediaItem | undefined;
    if (inTauri()) {
      const path = await invoke<string>("save_recording", { projectPath, name, data: toBase64(wav.buffer as ArrayBuffer) });
      item = (await importPaths([path]))[0];
    } else {
      // Fora do app (navegador): fica só na memória.
      const file = new File([wav], name, { type: "audio/wav" });
      item = { id: crypto.randomUUID(), file, path: null, url: URL.createObjectURL(file), name, kind: "audio", size: file.size, duration };
      setMedia((current) => [...current, item!]);
    }
    if (!item) throw new Error("o arquivo não entrou na biblioteca");
    const end = start + duration;
    const { tracks: currentTracks, clips: currentClips } = timelineRef.current;
    const free = currentTracks.find((track) => track.kind === "audio" && !track.locked
      && !currentClips.some((clip) => clip.trackId === track.id && clip.start < end - 1e-6 && clip.start + clip.duration > start + 1e-6));
    const used = dropMediaItem({ ...item, duration }, free?.id ?? "audio", start, duration);
    if (!used) throw new Error("não coube na timeline");
    const track = timelineRef.current.tracks.find((entry) => entry.id === used);
    if (options.voiceTrack && track && !track.ducking) setTrackDucking(used, DEFAULT_DUCKING);
    setNotice(`Narração de ${formatSeconds(duration)}s gravada${inTauri() ? ` em “${item.path}”` : " (só na memória, fora do app)"} e colocada em ${formatTimecode(start)}.`);
  }

  /** Conteúdo e aparência de um texto. Digitar / arrastar um controle vira um só passo de desfazer. */
  function updateClipText(clipId: string, change: Partial<ClipText>, mergeKey?: string) {
    editClips((current) => current.map((clip) => {
      if (clip.id !== clipId || !clip.text || isLocked(clip.trackId)) return clip;
      const text = validText({ ...clip.text, ...change });
      return text && JSON.stringify(text) !== JSON.stringify(clip.text) ? { ...clip, text } : clip;
    }), mergeKey);
  }

  /** Modelo no texto selecionado: troca aparência e animações, mantém o que está escrito. */
  function applyTextTemplate(clipId: string, template: TextTemplate) {
    editClips((current) => current.map((clip) => {
      if (clip.id !== clipId || !clip.text || isLocked(clip.trackId)) return clip;
      const ready = templateClip(template);
      const next: TimelineClip = { ...clip, text: { ...ready.text, content: clip.text.content } };
      for (const key of ["animIn", "animOut", "loop"] as const) { if (ready[key]) (next as any)[key] = ready[key]; else delete next[key]; }
      return next;
    }));
    setNotice(`Modelo “${template.name}” aplicado. Ctrl+Z desfaz.`);
  }

  /** Texto novo no playhead, numa trilha de vídeo por cima do que aparece ali (cria uma se precisar). */
  function addText(template: TextTemplate | null) {
    const duration = DEFAULT_TEXT_DURATION;
    const start = roundTime(playheadRef.current);
    const clipId = crypto.randomUUID();
    const ready = template ? templateClip(template) : { text: makeText() };
    let created = false;
    editTimeline((state) => {
      let trackId = overlayTrack(state.tracks, state.clips, start, start + duration);
      let tracks = state.tracks;
      if (!trackId) { const track = newTrack("video"); tracks = [...tracks, track]; trackId = track.id; created = true; }
      return { ...state, tracks, clips: [...state.clips, { id: clipId, mediaId: TEXT_MEDIA_ID, trackId, start, duration, inPoint: 0, ...ready }] };
    });
    setSelectedClipId(clipId);
    setSelectedCaptionId(null);
    setPlaying(false);
    setPreviewMode("program");
    setPropsTab("text");
    setNotice(`Texto${template ? ` “${template.name}”` : ""} no playhead${created ? ", numa trilha nova" : ""}. Edite na aba Texto e arraste no preview.`);
  }

  /** Mesma cor (ou as originais) em todas as imagens e vídeos das trilhas destravadas. */
  function applyColorToAll(color: ClipColor | null) {
    let changed = 0;
    editClips((current) => current.map((clip) => {
      if (isLocked(clip.trackId) || mediaOf(clip.mediaId)?.kind === "audio") return clip;
      const next = { ...clip };
      if (color) next.color = color; else delete next.color;
      if (JSON.stringify(next) === JSON.stringify(clip)) return clip;
      changed++;
      return next;
    }));
    setNotice(changed ? `${color ? "Cor aplicada" : "Cores originais"} em ${changed} clipe(s). Ctrl+Z desfaz.` : "Nada para mudar.");
  }

  /** Mesmo LUT (ou nenhum) em todas as imagens e vídeos das trilhas destravadas. */
  function applyLutToAll(lut: ClipLut | null) {
    let changed = 0;
    editClips((current) => current.map((clip) => {
      const kind = mediaOf(clip.mediaId)?.kind;
      if (isLocked(clip.trackId) || clip.text || (kind !== "image" && kind !== "video")) return clip;
      const next = { ...clip };
      if (lut) next.lut = lut; else delete next.lut;
      if (JSON.stringify(next) === JSON.stringify(clip)) return clip;
      changed++;
      return next;
    }));
    setNotice(changed ? `${lut ? "LUT aplicado" : "LUT tirado"} em ${changed} clipe(s). Ctrl+Z desfaz.` : "Nada para mudar.");
  }

  /** Fundo desfocado em todas as imagens e vídeos das trilhas destravadas. */
  function applyBackdropToAll(backdrop: number | null) {
    let changed = 0;
    editClips((current) => current.map((clip) => {
      const kind = mediaOf(clip.mediaId)?.kind;
      if (isLocked(clip.trackId) || clip.text || (kind !== "image" && kind !== "video")) return clip;
      const next = { ...clip };
      if (backdrop) { next.backdrop = backdrop; if (next.fit === "cover") next.fit = "contain"; } else delete next.backdrop;
      if (JSON.stringify(next) === JSON.stringify(clip)) return clip;
      changed++;
      return next;
    }));
    setNotice(changed ? `Fundo desfocado em ${changed} clipe(s). Ctrl+Z desfaz.` : "Nada para mudar.");
  }

  /** Sorteia entre os tipos escolhidos em todos os cortes (sem repetir em cortes seguidos). */
  function mixTransitionsOnCuts(types: TransitionType[], duration: number) {
    const cuts = clipsRefCuts();
    const mix = mixTransitions(types, cuts.length);
    const byId = new Map(cuts.map((clip, index) => [clip.id, makeTransition(mix[index], duration)]));
    editClips((current) => current.map((clip) => byId.has(clip.id) ? { ...clip, transition: byId.get(clip.id)! } : clip));
    setNotice(`Transições sorteadas em ${cuts.length} corte(s). Ctrl+Z desfaz.`);
  }
  /** Cortes (clipe colado no anterior) das trilhas destravadas, em ordem de trilha e de tempo. */
  function clipsRefCuts() {
    const current = timelineRef.current.clips;
    return current.filter((clip) => !isLocked(clip.trackId) && previousAdjacent(clip, current))
      .sort((a, b) => a.trackId.localeCompare(b.trackId) || a.start - b.start);
  }

  /** Mesma transição (ou nenhuma) em todos os cortes: clipes colados no anterior, em trilhas destravadas. */
  function applyTransitionToAllCuts(transition: ClipTransition | null) {
    let changed = 0;
    editClips((current) => current.map((clip) => {
      if (isLocked(clip.trackId) || !previousAdjacent(clip, current)) return clip;
      const next = { ...clip };
      if (transition) next.transition = transition; else delete next.transition;
      if (JSON.stringify(next) === JSON.stringify(clip)) return clip;
      changed++;
      return next;
    }));
    setNotice(changed ? `${transition ? "Transição aplicada" : "Transição tirada"} em ${changed} corte(s). Ctrl+Z desfaz.` : "Nada para mudar.");
  }

  /** Arrastando uma legenda no preview: só ela muda de lugar (um arraste = um passo de desfazer). */
  function moveCaptionInPreview(captionId: string, x: number, y: number, gesture: string) {
    setCaptionMoveChoice(null);
    setPlaying(false);
    editCaptions((current) => current.map((caption) => caption.id === captionId ? { ...caption, x, y } : caption), gesture);
  }

  /** "Todas": a posição arrastada vira a do estilo e ninguém fica com posição própria. */
  function moveAllCaptionsTo() {
    if (captionMoveChoice) moveAllCaptionsToPoint(captionMoveChoice.x, captionMoveChoice.y);
  }

  function moveAllCaptionsToPoint(x: number, y: number) {
    setCaptionStyle((style) => ({ ...style, position: "custom", x, y }));
    editCaptions((current) => current.some((caption) => caption.x !== undefined || caption.y !== undefined)
      ? current.map(({ x: _x, y: _y, ...caption }) => caption) : current);
    setCaptionMoveChoice(null);
    setNotice("Todas as legendas foram para a nova posição.");
  }

  /** Legenda com posição própria volta para a posição do estilo. */
  function resetCaptionPosition(captionId: string) {
    editCaptions((current) => current.map((caption) => {
      if (caption.id !== captionId) return caption;
      const { x: _x, y: _y, ...rest } = caption;
      return rest;
    }));
  }

  // Ao selecionar um clipe estando na aba "Mídia", abre os ajustes do clipe.
  useEffect(() => {
    if (!selectedClipId) return;
    const clip = timelineRef.current.clips.find((entry) => entry.id === selectedClipId);
    if (clip?.text && (propsTab === "media" || propsTab === "frame")) setPropsTab("text");
    else if (!clip?.text && propsTab === "media") setPropsTab("frame");
  }, [selectedClipId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Clique no preview: seleciona o clipe (e pausa, para editar com calma). */
  function selectClipFromPreview(clipId: string | null) {
    setSelectedClipId(clipId);
    if (clipId) { setSelectedCaptionId(null); setPlaying(false); }
  }

  /** Muda o clipe no instante do playhead (onde entram os keyframes). Com keyframes, pausa: o valor é daquele instante. */
  function editClipAtPlayhead(clipId: string, edit: (clip: TimelineClip, t: number) => TimelineClip, gesture?: string) {
    const now = roundTime(playheadRef.current);
    editClips((current) => {
      const target = current.find((clip) => clip.id === clipId);
      if (!target || isLocked(target.trackId)) return current;
      const next = edit(target, roundTime(Math.min(target.duration, Math.max(0, now - target.start))));
      if (playing && (target.keys || next.keys)) { setPlaying(false); setPlayhead(now); }
      return JSON.stringify(next) === JSON.stringify(target) ? current : current.map((clip) => clip.id === clipId ? next : clip);
    }, gesture);
  }

  /** Arraste no preview: um arraste inteiro vira um só passo de desfazer. */
  const updatePlacement = (clipId: string, placement: ClipPlacement, gesture: string) =>
    editClipAtPlayhead(clipId, (clip, t) => placeClipAt(clip, placement, t), gesture);

  /** Copia a entrada e a saída de um clipe para todas as imagens destravadas. */
  function copyAnimationsToImages(sourceId: string) {
    const source = timelineRef.current.clips.find((clip) => clip.id === sourceId);
    if (!source) return;
    const targets = new Set(timelineRef.current.clips
      .filter((clip) => clip.id !== sourceId && mediaOf(clip.mediaId)?.kind === "image" && !isLocked(clip.trackId))
      .map((clip) => clip.id));
    if (!targets.size) { setNotice("Não há outras imagens destravadas na timeline."); return; }
    editClips((current) => current.map((clip) => {
      if (!targets.has(clip.id)) return clip;
      const { animIn: _in, animOut: _out, ...rest } = clip;
      return { ...rest, ...(source.animIn ? { animIn: source.animIn } : {}), ...(source.animOut ? { animOut: source.animOut } : {}) };
    }));
    setNotice(`Entrada e saída copiadas para ${targets.size} imagem(ns). Ctrl+Z desfaz.`);
  }

  /** Aplica um movimento (ou alterna vários) em todas as imagens de trilhas destravadas, em ordem de tempo. */
  function applyMotionToAllImages({ choice, intensity, smooth, fit }: ApplyAllOptions) {
    const images = timelineRef.current.clips
      .filter((clip) => mediaOf(clip.mediaId)?.kind === "image" && !isLocked(clip.trackId))
      .sort((a, b) => a.start - b.start);
    if (!images.length) { setNotice("Não há imagens destravadas na timeline."); return; }
    const order = new Map(images.map((clip, index) => [clip.id, index]));
    editClips((current) => current.map((clip) => {
      const index = order.get(clip.id);
      if (index === undefined) return clip;
      const next: TimelineClip = { ...clip };
      const motion = makeMotion(presetForIndex(choice, index), intensity, smooth);
      if (motion) next.motion = motion; else delete next.motion;
      if (fit === "cover") next.fit = "cover";
      return next;
    }));
    const label = choice === "alternate" ? "movimentos alternados" : MOTION_PRESETS.find((entry) => entry.id === choice)?.label.toLowerCase();
    setNotice(`${images.length} imagem(ns) com ${label}. Ctrl+Z desfaz.`);
  }

  /** Coloca um clipe em [start, fim) de uma trilha, sobrescrevendo o que estiver embaixo. */
  function placeClip(current: TimelineClip[], clip: TimelineClip) {
    return placeAll(current, [clip]);
  }

  function placeAll(current: TimelineClip[], placed: TimelineClip[]) {
    const { clips: next, touched } = placeClips(current, placed, hasSource);
    if (touched) setNotice(`${touched} clipe(s) sobrescrito(s) na trilha. Use Ctrl+Z para desfazer.`);
    return next;
  }

  /** Fim de um arraste com vários clipes. */
  function moveClips(moved: TimelineClip[]) {
    editClips((current) => {
      const place = new Map(moved.map((clip) => [clip.id, clip]));
      const next = current.flatMap((clip) => {
        const to = place.get(clip.id);
        return to && !isLocked(clip.trackId) && !isLocked(to.trackId) ? [{ ...clip, start: to.start, trackId: to.trackId }] : [];
      });
      if (next.every((clip) => { const old = current.find((entry) => entry.id === clip.id)!; return old.start === clip.start && old.trackId === clip.trackId; })) return current;
      return placeAll(current, next);
    });
  }

  function moveClip(clipId: string, geometry: ClipGeometry, trackId: string) {
    editClips((current) => {
      const target = current.find((clip) => clip.id === clipId);
      if (!target || isLocked(target.trackId) || isLocked(trackId)) return current;
      const moved: TimelineClip = { ...target, ...geometry, trackId };
      if (moved.start === target.start && moved.duration === target.duration && moved.trackId === target.trackId) return current;
      return placeClip(current, moved);
    });
  }

  function removeClip(clipId: string) {
    const clip = timelineRef.current.clips.find((entry) => entry.id === clipId);
    if (!clip) return;
    if (isLocked(clip.trackId)) { setNotice("Esta trilha está travada. Destrave para remover o clipe."); return; }
    // Em cascata: os seguintes da trilha voltam e fecham o buraco.
    const followers = ripple ? new Set(rippleFollowers(clip, timelineRef.current.clips).map((entry) => entry.id)) : new Set<string>();
    editClips((current) => shiftClips(current.filter((entry) => entry.id !== clipId), followers, -clip.duration));
    if (selectedClipId === clipId) setSelectedClipId(null);
  }

  /** Clipes selecionados que dá para editar (fora de trilhas travadas). */
  const editableSelection = () => {
    const ids = new Set(selectedIds);
    return timelineRef.current.clips.filter((clip) => ids.has(clip.id) && !isLocked(clip.trackId));
  };

  function removeSelected() {
    const targets = editableSelection();
    if (!targets.length) { if (selectedIds.length) setNotice("Esta trilha está travada. Destrave para remover o clipe."); return; }
    editClips((current) => removeClips(current, new Set(targets.map((clip) => clip.id)), ripple));
    setSelection([]);
    if (targets.length > 1) setNotice(`${targets.length} clipes removidos. Ctrl+Z desfaz.`);
  }

  /** Divide o clipe selecionado no playhead; sem seleção, divide todos os clipes sob o playhead (exceto em trilhas travadas). */
  function splitAtPlayhead() {
    const current = timelineRef.current.clips;
    const at = playheadRef.current;
    const chosen = current.filter((clip) => selectedIds.includes(clip.id));
    const candidates = (chosen.length ? chosen : current.filter((clip) => clip.start < at && clipEnd(clip) > at))
      .filter((clip) => !isLocked(clip.trackId));
    const targets = new Set(candidates.map((clip) => clip.id));
    let splits = 0;
    const added = new Set<string>();
    const next = current.flatMap((clip) => {
      if (!targets.has(clip.id)) return [clip];
      const parts = splitClip(clip, at, crypto.randomUUID(), hasSource(clip));
      if (!parts) return [clip];
      splits++;
      added.add(parts[1].id);
      return parts;
    });
    if (!splits) {
      setNotice(chosen.length ? "Posicione o playhead dentro do clipe selecionado (e destravado) para dividir." : "Não há clipe sob o playhead para dividir.");
      return;
    }
    editClips(() => regroupAfterSplit(next, added, at));
    setNotice(splits === 1 ? "Clipe dividido no playhead." : `${splits} clipes divididos no playhead.`);
  }

  /** Copia os clipes selecionados para o fim das trilhas deles (vários mantêm a distância entre si). */
  function duplicateSelected() {
    if (!selectedIds.length) { setNotice("Selecione um clipe para duplicar."); return; }
    const targets = editableSelection();
    if (!targets.length) { setNotice("Esta trilha está travada."); return; }
    const end = Math.max(...targets.map((clip) => trackEnd(timelineRef.current.clips, clip.trackId)));
    const first = Math.min(...targets.map((clip) => clip.start));
    const copies = renewGroups(targets.map((clip): TimelineClip => ({ ...clip, id: crypto.randomUUID(), start: roundTime(clip.start - first + end) })));
    editClips((current) => [...current, ...copies]);
    setSelection(copies.map((clip) => clip.id));
    setNotice(copies.length > 1 ? `${copies.length} clipes duplicados no fim das trilhas.` : "Clipe duplicado no fim da trilha.");
  }

  function copySelected() {
    const copied = timelineRef.current.clips.filter((clip) => selectedIds.includes(clip.id));
    if (!copied.length) { setNotice("Selecione um clipe para copiar."); return; }
    clipboardRef.current = copied;
    setNotice(copied.length > 1 ? `${copied.length} clipes copiados. Use Ctrl+V para colar no playhead.` : "Clipe copiado. Use Ctrl+V para colar no playhead.");
  }

  /** Cola no playhead, nas trilhas originais (ou em outras do mesmo tipo), sobrescrevendo o que houver ali. */
  function pasteAtPlayhead() {
    const copied = clipboardRef.current.flatMap((clip) => {
      const item = mediaOf(clip.mediaId);
      return clip.text || item ? [{ clip, kind: clip.text ? "video" as const : trackKindFor(item!.kind) }] : [];
    });
    if (!copied.length) { setNotice("Nada para colar."); return; }
    const result = pasteCopies(copied, timelineRef.current.tracks, playheadRef.current);
    const pasted = { ...result, clips: renewGroups(result.clips) };
    setNotice(copied.length > 1 ? `${copied.length} clipes colados no playhead.` : "Clipe colado no playhead.");
    editTimeline((state) => ({ ...state, tracks: pasted.tracks, clips: placeAll(state.clips, pasted.clips) }));
    setSelection(pasted.clips.map((clip) => clip.id));
    setSelectedCaptionId(null);
  }

  /** Junta os clipes selecionados num grupo (grupos que já existiam na seleção viram um só). */
  function groupSelected() {
    const targets = editableSelection();
    if (targets.length < 2) { setNotice("Selecione dois clipes ou mais (em trilhas destravadas) para agrupar."); return; }
    if (targets[0].group && targets.every((clip) => clip.group === targets[0].group)) { setNotice("Estes clipes já estão agrupados."); return; }
    const group = crypto.randomUUID();
    editClips((current) => groupClips(current, new Set(targets.map((clip) => clip.id)), group));
    setNotice(`${targets.length} clipes agrupados: clicar em um seleciona todos. Duplo clique escolhe só um.`);
  }

  function ungroupSelected() {
    const targets = editableSelection().filter((clip) => clip.group);
    if (!targets.length) { setNotice("Não há grupo na seleção."); return; }
    editClips((current) => ungroupClips(current, new Set(targets.map((clip) => clip.id))));
    setNotice("Clipes desagrupados.");
  }

  /** Empurra a seleção; para quando o primeiro clipe encosta num vizinho. */
  function nudgeSelected(delta: number) {
    const ids = new Set(editableSelection().map((clip) => clip.id));
    if (!ids.size) return;
    editClips((current) => {
      const room = nudgeRoom(current, ids, delta);
      return Math.abs(room) < 1e-6 ? current : shiftClips(current, ids, room);
    });
  }

  // ---- Trilhas -------------------------------------------------------------------
  function addTrack(kind: TrackKind) {
    editTimeline((state) => ({ ...state, tracks: [...state.tracks, newTrack(kind)] }));
    setNotice(`Trilha de ${kind === "video" ? "vídeo" : "áudio"} adicionada.`);
  }

  function removeTrack(trackId: string) {
    editTimeline((state) => {
      const track = state.tracks.find((entry) => entry.id === trackId);
      const sameKind = state.tracks.filter((entry) => entry.kind === track?.kind).length;
      if (!track || sameKind <= 1 || state.clips.some((clip) => clip.trackId === trackId)) return state;
      return { ...state, tracks: state.tracks.filter((entry) => entry.id !== trackId) };
    });
  }

  function toggleTrack(trackId: string, flag: TrackFlag) {
    editTimeline((state) => ({ ...state, tracks: state.tracks.map((track) => track.id === trackId ? { ...track, [flag]: !track[flag] } : track) }));
  }

  // ---- Melhorar voz --------------------------------------------------------------
  useVoicePreparation(timeline, media);

  /** Liga, troca a força ou desliga (null) nos clipes com som; os outros da lista ficam como estão. */
  function setVoice(clipIds: string[], level: VoiceLevel | null) {
    const ids = new Set(clipIds);
    editClips((current) => current.map((clip) => {
      if (!ids.has(clip.id) || clip.text || isLocked(clip.trackId) || clip.voice === (level ?? undefined)) return clip;
      const { voice: _voice, ...rest } = clip;
      return level ? { ...rest, voice: level } : rest;
    }));
  }

  // ---- Cortar silêncio -----------------------------------------------------------
  const [speechOpen, setSpeechOpen] = useState(false);
  const [silenceClipId, setSilenceClipId] = useState<string | null>(null);
  const silenceClip = clips.find((clip) => clip.id === silenceClipId) ?? null;
  const silenceItem = silenceClip ? mediaOf(silenceClip.mediaId) : undefined;

  function openSilence(clipId: string) {
    const clip = timelineRef.current.clips.find((entry) => entry.id === clipId);
    if (!clip || isLocked(clip.trackId)) return;
    if (mediaOf(clip.mediaId)?.missing) { setNotice("A mídia deste clipe não foi encontrada. Use Relinkar na biblioteca."); return; }
    setPlaying(false);
    setSilenceClipId(clipId);
  }

  /** Tira as pausas (um só passo de desfazer). */
  function cutSilence({ cuts, allTracks, follow }: SilenceCut) {
    const source = silenceClip;
    setSilenceClipId(null);
    if (!source) return;
    const before = timelineRef.current;
    const trackIds = new Set((allTracks ? before.tracks.map((track) => track.id) : linkedClips(source, before.clips).map((clip) => clip.trackId)).filter((id) => !isLocked(id)));
    editTimeline((state) => applyCuts(state, cuts, trackIds, { hasSource, follow }));
    setSelection([]);
    movePlayhead(timeAfterCuts(playheadRef.current, cuts));
    setNotice(`${cuts.length} pausa(s) cortada(s). Ctrl+Z desfaz tudo de uma vez.`);
  }

  // ---- Marcadores ----------------------------------------------------------------
  function editMarkers(updater: (current: Marker[]) => Marker[], mergeKey?: string) {
    editTimeline((state) => ({ ...state, markers: updater(state.markers ?? []) }), mergeKey);
  }

  function selectMarker(marker: Marker, goTo = true) {
    setSelection([]);
    setSelectedCaptionId(null);
    setSelectedMarkerId(marker.id);
    if (goTo) movePlayhead(marker.time);
  }

  /** Marca o instante do playhead (se já houver um marcador ali, seleciona). */
  function addMarker() {
    const time = roundTime(playheadRef.current), current = timelineRef.current.markers ?? [];
    const existing = markerAt(current, time);
    if (existing) { selectMarker(existing, false); setNotice("Já existe um marcador neste ponto."); return; }
    const marker: Marker = { id: crypto.randomUUID(), time, name: nextMarkerName(current), color: markerColorRef.current };
    editMarkers((list) => [...list, marker]);
    selectMarker(marker, false);
    setNotice(`“${marker.name}” criado em ${formatTimecode(time)}.`);
  }

  function updateMarker(id: string, change: Partial<Marker>, mergeKey?: string) {
    if (change.color) markerColorRef.current = change.color;
    editMarkers((list) => list.map((marker) => marker.id === id ? { ...marker, ...change, id } : marker), mergeKey);
  }

  function removeMarker(id: string) {
    editMarkers((list) => list.filter((marker) => marker.id !== id));
    setSelectedMarkerId(null);
    setNotice("Marcador removido. Ctrl+Z desfaz.");
  }

  function goToMarker(direction: -1 | 1) {
    const marker = neighborMarker(timelineRef.current.markers ?? [], playheadRef.current, direction);
    if (marker) selectMarker(marker);
    else setNotice(direction > 0 ? "Não há marcador depois deste ponto." : "Não há marcador antes deste ponto.");
  }

  // ---- Legendas -----------------------------------------------------------------
  function editCaptions(updater: (current: Caption[]) => Caption[], mergeKey?: string) {
    editTimeline((state) => {
      const next = updater(state.captions);
      return next === state.captions ? state : { ...state, captions: next };
    }, mergeKey);
  }

  function selectCaption(id: string | null) {
    setSelectedCaptionId(id);
    if (id) { setSelectedClipId(null); setPreviewMode("program"); }
  }

  /** Muda texto ou tempos de uma legenda (fim sempre depois do início). */
  function updateCaption(id: string, change: Partial<Caption>) {
    editCaptions((current) => {
      const target = current.find((caption) => caption.id === id);
      if (!target) return current;
      const next = { ...target, ...change, id };
      next.start = roundTime(Math.max(0, next.start));
      if (change.start !== undefined && change.end === undefined && next.end - next.start < 0.1) next.end = roundTime(next.start + (target.end - target.start));
      if (next.end - next.start < 0.1) { setNotice("O fim da legenda precisa ser depois do início."); return current; }
      next.end = roundTime(next.end);
      if (next.start === target.start && next.end === target.end && next.text === target.text) return current;
      const timed = retimeCaption(target, next);
      return sortCaptions(current.map((caption) => caption.id === id ? timed : caption));
    });
  }

  function addCaptionAt(at: number) {
    const caption = newCaptionAt(timelineRef.current.captions, at, crypto.randomUUID());
    if (!caption) { setNotice("Já existe uma legenda nesse ponto. Mova o playhead para um trecho vazio."); return; }
    editCaptions((current) => sortCaptions([...current, caption]));
    selectCaption(caption.id);
    setNotice("Legenda criada. Escreva o texto na barra acima da timeline.");
  }

  function removeCaption(id: string) {
    editCaptions((current) => current.filter((caption) => caption.id !== id));
    if (selectedCaptionId === id) setSelectedCaptionId(null);
    setNotice("Legenda removida. Ctrl+Z desfaz.");
  }

  function loadCaptionText(text: string, fileName: string) {
    const { captions: parsed, skipped, format } = parseCaptions(text);
    if (!parsed.length) { setNotice(`Nenhuma legenda válida em “${fileName}”.`); return; }
    const replaced = timelineRef.current.captions.length;
    editCaptions(() => parsed);
    setSelectedCaptionId(null);
    setPreviewMode("program");
    setNotice(`${parsed.length} legenda(s) importada(s) de “${fileName}” (${format.toUpperCase()})`
      + `${skipped ? `, ${skipped} bloco(s) inválido(s) ignorado(s)` : ""}${replaced ? `, substituindo ${replaced} anterior(es)` : ""}. Ctrl+Z desfaz.`);
  }

  async function importCaptions() {
    if (!inTauri()) { captionInputRef.current?.click(); return; }
    try {
      const path = await open({ multiple: false, title: "Importar legendas", filters: [{ name: "Legendas", extensions: ["srt", "vtt"] }] });
      if (!path || Array.isArray(path)) return;
      loadCaptionText(await invoke<string>("read_text_file", { path }), fileNameOf(path));
    } catch (error) { setNotice("Erro ao importar legendas: " + String(error)); }
  }

  async function exportCaptions(format: CaptionFormat) {
    const contents = formatCaptions(timelineRef.current.captions, format);
    const fileName = `${projectName.replace(/[^\p{L}\p{N}\-_ ]/gu, "_").trim() || "legendas"}.${format}`;
    if (!inTauri()) {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([contents], { type: "text/plain;charset=utf-8" }));
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return;
    }
    try {
      const path = await save({ title: `Exportar legendas ${format.toUpperCase()}`, defaultPath: fileName,
        filters: [{ name: format === "srt" ? "SubRip" : "WebVTT", extensions: [format] }] });
      if (!path) return;
      const finalPath = path.toLowerCase().endsWith(`.${format}`) ? path : `${path}.${format}`;
      await invoke("write_text_file", { path: finalPath, contents });
      setNotice(`Legendas exportadas em: ${finalPath}`);
    } catch (error) { setNotice("Erro ao exportar legendas: " + String(error)); }
  }

  function shiftAllCaptions(delta: number) {
    editCaptions((current) => shiftCaptions(current, delta), "shift-captions");
    setNotice(`Legendas ${delta < 0 ? "adiantadas" : "atrasadas"} ${formatSeconds(Math.abs(delta))}s. Ctrl+Z desfaz.`);
  }

  /** Legendas da transcrição, já revisadas: entram num passo só de desfazer. */
  function applySpeech(fresh: Caption[], from: TimelineClip[]) {
    editCaptions((current) => placeCaptions(current, fresh, from));
    setSpeechOpen(false);
    setSelectedCaptionId(null);
    setPreviewMode("program");
    setNotice(`${fresh.length} legenda(s) criada(s) a partir da fala. Ctrl+Z desfaz.`);
  }

  function clearCaptions() {
    const count = timelineRef.current.captions.length;
    editCaptions(() => []);
    setSelectedCaptionId(null);
    setNotice(`${count} legenda(s) removida(s). Ctrl+Z desfaz.`);
  }

  // ---- Montagem automática -------------------------------------------------------
  /** Coloca a montagem planejada na timeline como um único passo de desfazer. */
  function applyAssembly(plan: AssemblyPlan, narration: MediaItem | null) {
    editTimeline((state) => applyPlan(state, plan, narration));
    setAssemblyOpen(false);
    setSelectedClipId(null);
    setPlaying(false);
    setPlayhead(0);
    setPreviewMode("program");
    const warnings = plan.issues.filter((issue) => issue.level === "warning").length;
    setNotice(`Montagem pronta: ${plan.clips.length} arquivo(s)${narration ? " sincronizados com a narração" : ""}`
      + `${plan.skipped.length ? `, ${plan.skipped.length} ignorado(s)` : ""}${warnings ? `, ${warnings} aviso(s)` : ""}. Ctrl+Z desfaz.`);
  }

  // ---- Atalhos de teclado --------------------------------------------------------
  function handleShortcut(event: KeyboardEvent) {
    if (approval || assemblyOpen || exportOpen || unsaved || settingsOpen || silenceClipId || speechOpen) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    // Atalhos de arquivo: valem também com o cursor num campo de texto.
    if (ctrl && !event.altKey) {
      let fileAction: (() => void) | null = null;
      if (screen === "home") {
        if (key === "n") fileAction = () => startNewProject();
        else if (key === "o") fileAction = () => void openFromHome();
      } else if (key === "s" && event.shiftKey) fileAction = () => void saveProjectAs();
      else if (key === "s") fileAction = () => void saveProject();
      else if (key === "o") fileAction = openProject;
      else if (key === "n") fileAction = () => guardUnsaved("criar um projeto novo", () => resetProject(ratio));
      else if (key === "e" && clips.length) fileAction = () => setExportOpen(true);
      if (fileAction) { event.preventDefault(); fileAction(); return; }
    }
    if (screen !== "editor") return;
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) return;
    const step = event.shiftKey ? 1 : 0.1;
    if (ctrl && key === "z" && !event.shiftKey) undoEdit();
    else if (ctrl && (key === "y" || (key === "z" && event.shiftKey))) redoEdit();
    else if (ctrl && key === "d") duplicateSelected();
    else if (ctrl && key === "c") copySelected();
    else if (ctrl && key === "a") selectAllClips();
    else if (ctrl && key === "g") { if (event.shiftKey) ungroupSelected(); else groupSelected(); }
    else if (ctrl && key === "v") pasteAtPlayhead();
    else if (ctrl && (key === "arrowleft" || key === "arrowright")) goToMarker(key === "arrowleft" ? -1 : 1);
    else if (ctrl) return;
    else if (key === " ") togglePlay();
    else if (key === "delete" || key === "backspace") { if (selectedCaptionId) removeCaption(selectedCaptionId); else if (selectedMarkerId && markers.some((marker) => marker.id === selectedMarkerId)) removeMarker(selectedMarkerId); else removeSelected(); }
    else if (key === "s") splitAtPlayhead();
    else if (key === "m") { if (!event.repeat) addMarker(); }
    else if (key === "r") toggleRipple();
    else if (key === "arrowleft" && event.altKey) nudgeSelected(-step);
    else if (key === "arrowright" && event.altKey) nudgeSelected(step);
    else if (key === "arrowleft") movePlayhead(roundTime(Math.max(0, playheadRef.current - step)));
    else if (key === "arrowright") movePlayhead(roundTime(playheadRef.current + step));
    else if (key === "home") movePlayhead(0);
    else if (key === "end") movePlayhead(roundTime(timelineEndOf(timelineRef.current)));
    else if (key === "escape" && previewExpanded) void exitExpandedPreview();
    else if (key === "escape") { setSelectedClipId(null); setSelectedMarkerId(null); setSelectedCaptionId(null); }
    else if (key === "f" && !ctrl) void toggleFullscreenPreview();
    else return;
    event.preventDefault();
  }

  // Um único listener; ele sempre chama a versão mais recente do handler.
  const shortcutRef = useRef(handleShortcut);
  shortcutRef.current = handleShortcut;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcutRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // ---- Projeto -------------------------------------------------------------------
  const isUntitled = (name: string) => !name.trim() || name.trim() === "Projeto sem título";
  function createProjectSnapshot(name = projectName) {
    return {
      format: "sveproj", schemaVersion: 1, projectName: name, ratio,
      media: media.map(({ id, name, kind, size, path, duration }) => ({ id, name, kind, size, path, duration: duration ?? null })),
      tracks, clips, captions, markers, captionStyle, note: "Projeto com caminhos absolutos para mídia. Se arquivos forem movidos, use Relinkar na biblioteca.",
    };
  }

  async function writeProject(path: string): Promise<string> {
    const projectFilePath = path.toLowerCase().endsWith(".sveproj") ? path : `${path}.sveproj`;
    // Projeto ainda sem nome: passa a se chamar como o arquivo.
    const name = isUntitled(projectName) ? projectFileName(projectFilePath) : projectName;
    await invoke("save_project_file", {
      path: projectFilePath,
      contents: JSON.stringify(createProjectSnapshot(name), null, 2),
    });
    setProjectName(name);
    setProjectPath(projectFilePath);
    setNotice(`Projeto salvo com sucesso em: ${projectFilePath}`);
    markClean();
    removeBackup(autosaveId);
    setLastBackup(null);
    lastFileSaveRef.current = Date.now();
    remember(projectFilePath, { name });
    void refreshThumb(projectFilePath, clips, media);
    return projectFilePath;
  }

  /** Coloca o projeto atual no topo dos recentes. */
  function remember(path: string, override: Partial<RecentProject> = {}) {
    setRecent(rememberProject({ path, name: projectName || projectFileName(path), ratio, openedAt: Date.now(),
      duration: timelineEnd, clips: clips.length, ...override }));
  }

  async function saveProjectAs(): Promise<boolean> {
    try {
      const suggestedName = `${projectName.replace(/[^a-z0-9-_]/gi, "_") || "projeto"}.sveproj`;
      const path = await save({
        title: "Salvar projeto como",
        defaultPath: projectPath ?? suggestedName,
        filters: [{ name: "Projeto Social Video Editor", extensions: ["sveproj"] }],
      });
      if (!path) {
        setNotice("Salvamento cancelado.");
        return false;
      }
      savedPathRef.current = await writeProject(path);
      return true;
    } catch (error) {
      setNotice(`Não foi possível salvar o projeto: ${String(error)}`);
      return false;
    }
  }

  /** Salvar pedido pelo Assistente e já aprovado: devolve o arquivo gravado (null = a pessoa desistiu). */
  const savedPathRef = useRef<string | null>(null);
  async function saveForAgent(path: string | null): Promise<string | null> {
    if (path) return writeProject(path);
    return await saveProjectAs() ? savedPathRef.current : null;
  }

  async function saveProject(): Promise<boolean> {
    if (!projectPath) return saveProjectAs();
    try {
      await writeProject(projectPath);
      return true;
    } catch (error) {
      setNotice(`Não foi possível salvar o projeto: ${String(error)}`);
      return false;
    }
  }

  /** Projeto novo e vazio (biblioteca, timeline, legendas e histórico zerados). */
  function resetProject(nextRatio: string) {
    setMedia([]);
    setSelectedId(null);
    setTimelineNow({ tracks: defaultTracks(), clips: [], captions: [] });
    applyHistory(emptyHistory());
    clipboardRef.current = [];
    setSelectedClipId(null);
    setSelectedCaptionId(null);
    setCaptionStyle(DEFAULT_CAPTION_STYLE);
    setProjectName("Projeto sem título");
    setProjectPath(null);
    setRatio(nextRatio);
    setPlaying(false);
    setPlayhead(0);
    setPreviewMode("program");
    setNotice("Projeto novo. Importe mídias ou use a montagem automática.");
    markClean();
    startBackupSession();
  }

  /** Antes de sair do projeto: se houver alterações não salvas, pergunta. */
  function guardUnsaved(action: string, run: () => void) {
    if (dirtyRef.current) setUnsaved({ action, run });
    else run();
  }

  async function saveThenLeave() {
    if (!unsaved) return;
    setSavingBeforeLeave(true);
    const ok = await saveProject();
    setSavingBeforeLeave(false);
    if (!ok) return; // cancelou ou falhou: continua no projeto
    const { run } = unsaved;
    setUnsaved(null);
    run();
  }

  function goHome() {
    guardUnsaved("voltar à tela inicial", () => { resetProject(ratio); setScreen("home"); setRecent(loadRecent()); });
  }

  /** Começa um projeto pela tela inicial (e, se quiser, já importa algo). */
  function startNewProject(then?: () => void) {
    resetProject(ratio);
    setScreen("editor");
    if (then) setTimeout(then, 0);
  }

  async function chooseProjectFile() {
    const path = await open({
      multiple: false,
      title: "Abrir projeto",
      filters: [{ name: "Projeto Social Video Editor", extensions: ["sveproj"] }],
    });
    return !path || Array.isArray(path) ? null : path;
  }

  /** Abrir pelo botão (pede para salvar antes, se preciso). */
  function openProject() {
    guardUnsaved("abrir outro projeto", async () => {
      const path = await chooseProjectFile();
      if (path) await openProjectAt(path);
    });
  }

  /** Abre um projeto; `recovery` = está recuperando uma cópia de segurança (volta para o arquivo original). */
  async function openProjectAt(path: string, recovery?: Recovery): Promise<boolean> {
    try {
      const contents = await invoke<string>("read_project_file", { path });
      const data = JSON.parse(contents);
      if (data.format !== "sveproj" || data.schemaVersion !== 1) {
        throw new Error("Formato ou versão não reconhecida.");
      }
      setProjectName(typeof data.projectName === "string" && !isUntitled(data.projectName) ? data.projectName : projectFileName(path));
      setRatio(typeof data.ratio === "string" ? data.ratio : "9:16");
      const savedMedia: any[] = Array.isArray(data.media) ? data.media : [];
      const mediaPaths: string[] = savedMedia.map((item) => typeof item?.path === "string" ? item.path : "");
      const fileInfos = await invoke<FileInfo[]>("media_file_info", { paths: mediaPaths });
      const validKinds: MediaKind[] = ["video", "image", "audio"];
      const restoredMedia: MediaItem[] = savedMedia.map((item, index): MediaItem => {
        const mediaPath = mediaPaths[index];
        const exists = Boolean(mediaPath && fileInfos[index]?.exists);
        const savedDuration = Number(item?.duration);
        return { id: String(item?.id || crypto.randomUUID()), file: null, path: mediaPath || null,
          url: exists ? convertFileSrc(mediaPath) : "", name: String(item?.name || "Mídia"),
          kind: validKinds.includes(item?.kind) ? item.kind : "other", size: fileInfos[index]?.size ?? Number(item?.size ?? 0), missing: !exists,
          duration: Number.isFinite(savedDuration) && savedDuration > 0 ? savedDuration : null };
      }).filter((item) => item.kind !== "other");

      // Trilhas: projetos antigos não têm; garante pelo menos uma de vídeo e uma de áudio.
      const savedTracks: any[] = Array.isArray(data.tracks) ? data.tracks : [];
      const restoredTracks: Track[] = savedTracks
        .filter((track) => typeof track?.id === "string" && (track.kind === "video" || track.kind === "audio"))
        .map((track): Track => {
          const volume = Number(track.volume);
          return { id: track.id, kind: track.kind, hidden: Boolean(track.hidden), muted: Boolean(track.muted), locked: Boolean(track.locked),
            ...(Number.isFinite(volume) && volume >= 0 && volume < 1 ? { volume } : {}),
            ...(track.solo ? { solo: true } : {}),
            ...(validDucking(track.ducking) ? { ducking: validDucking(track.ducking)! } : {}),
            ...(validTrackHeight(track.height) ? { height: validTrackHeight(track.height)! } : {}) };
        });
      if (!restoredTracks.some((track) => track.kind === "video")) restoredTracks.unshift(newTrack("video"));
      if (!restoredTracks.some((track) => track.kind === "audio")) restoredTracks.push(newTrack("audio"));

      // Só restaura clipes bem formados que apontam para mídia da biblioteca; trilha ausente ou incompatível → primeira compatível.
      const mediaById = new Map(restoredMedia.map((item) => [item.id, item]));
      const savedClips: any[] = Array.isArray(data.clips) ? data.clips : [];
      const restoredClips = savedClips.flatMap((clip): TimelineClip[] => {
        const start = Number(clip?.start), duration = Number(clip?.duration), inPoint = Number(clip?.inPoint ?? 0);
        const speed = Number(clip?.speed ?? 1);
        const volume = Number(clip?.volume ?? 1), fadeIn = Number(clip?.fadeIn ?? 0), fadeOut = Number(clip?.fadeOut ?? 0);
        // Texto: não aponta para mídia da biblioteca.
        const text = validText(clip?.text);
        const item = typeof clip?.mediaId === "string" ? mediaById.get(clip.mediaId) : undefined;
        if ((!item && !text) || !Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) return [];
        const kind = text ? "video" : trackKindFor(item!.kind);
        const track = restoredTracks.find((entry) => entry.id === clip.trackId && entry.kind === kind)
          ?? restoredTracks.find((entry) => entry.kind === kind)!;
        return [{ id: typeof clip.id === "string" ? clip.id : crypto.randomUUID(), mediaId: text ? TEXT_MEDIA_ID : item!.id, trackId: track.id,
          ...(text ? { text } : {}),
          ...(validLoop(clip.loop) ? { loop: validLoop(clip.loop)! } : {}),
          ...(!text && validChroma(clip.chroma) ? { chroma: validChroma(clip.chroma)! } : {}),
          ...(!text && validMatte(clip.matte) ? { matte: validMatte(clip.matte)! } : {}),
          ...(validBlend(clip.blend) ? { blend: validBlend(clip.blend)! } : {}),
          ...(validAmount(clip.blur) ? { blur: validAmount(clip.blur)! } : {}),
          ...(!text && validAmount(clip.backdrop) ? { backdrop: validAmount(clip.backdrop)! } : {}),
          ...(!text && validLut(clip.lut) ? { lut: validLut(clip.lut)! } : {}),
          ...(!text && validCrop(clip.crop) ? { crop: validCrop(clip.crop)! } : {}),
          ...(!text && validVoice(clip.voice) ? { voice: validVoice(clip.voice)! } : {}),
          ...(typeof clip.group === "string" && clip.group ? { group: clip.group } : {}),
          start: Math.max(0, start), duration, inPoint: Number.isFinite(inPoint) ? Math.max(0, inPoint) : 0,
          ...(Number.isFinite(speed) && speed > 0 && speed !== 1 ? { speed } : {}),
          ...(Number.isFinite(volume) && volume >= 0 && volume < 1 ? { volume } : {}),
          ...(Number.isFinite(fadeIn) && fadeIn > 0 ? { fadeIn } : {}),
          ...(Number.isFinite(fadeOut) && fadeOut > 0 ? { fadeOut } : {}),
          ...(isValidFit(clip.fit) && clip.fit !== "contain" ? { fit: clip.fit } : {}),
          ...(validMotion(clip.motion) ? { motion: validMotion(clip.motion)! } : {}),
          ...(validAnimation(clip.animIn) ? { animIn: validAnimation(clip.animIn)! } : {}),
          ...(validAnimation(clip.animOut) ? { animOut: validAnimation(clip.animOut)! } : {}),
          ...(validPlacement(clip.placement) ? { placement: validPlacement(clip.placement)! } : {}),
          ...(validOpacity(clip.opacity) !== null ? { opacity: validOpacity(clip.opacity)! } : {}),
          ...(validKeys(clip.keys) ? { keys: validKeys(clip.keys)! } : {}),
          ...(validTransition(clip.transition) ? { transition: validTransition(clip.transition)! } : {}),
          ...(validColor(clip.color) ? { color: validColor(clip.color)! } : {}) }];
      });
      setMedia(restoredMedia);
      setSelectedId(restoredMedia.find((item) => !item.missing)?.id ?? restoredMedia[0]?.id ?? null);
      const savedCaptions: any[] = Array.isArray(data.captions) ? data.captions : [];
      const restoredCaptions: Caption[] = sortCaptions(savedCaptions.flatMap((caption): Caption[] => {
        const start = Number(caption?.start), end = Number(caption?.end);
        const text = typeof caption?.text === "string" ? caption.text.trim() : "";
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || !text) return [];
        const x = Number(caption?.x), y = Number(caption?.y);
        return [{ id: typeof caption.id === "string" ? caption.id : crypto.randomUUID(), start, end, text,
          ...validWordTimes(caption.words),
          ...(Number.isFinite(x) && Number.isFinite(y) ? { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) } : {}) }];
      }));
      setCaptionStyle(validCaptionStyle(data.captionStyle, DEFAULT_CAPTION_STYLE));
      setTimelineNow({ tracks: restoredTracks, clips: restoredClips, captions: restoredCaptions, markers: validMarkers(data.markers) });
      setSelectedCaptionId(null);
      setSelectedMarkerId(null);
      applyHistory(emptyHistory());
      clipboardRef.current = [];
      setSelectedClipId(null);
      setPlaying(false);
      setPlayhead(0);
      setPreviewMode("program");
      setProjectPath(recovery ? recovery.originalPath : path);
      void loadMediaDurations(restoredMedia.filter((item) => !item.missing && !item.duration));
      const missingCount = restoredMedia.filter((item) => item.missing).length;
      setNotice(missingCount ? `Projeto aberto, ${missingCount} mídia(s) ausente(s). Use Relinkar.` : "Projeto aberto com biblioteca e timeline restauradas.");
      markClean();
      setScreen("editor");
      if (recovery) {
        // Continua na mesma cópia e fica como "não salvo" até você salvar.
        removeBackup(autosaveId);
        setAutosaveId(recovery.id);
        setForceDirty(true);
        setNotice(`Projeto recuperado da cópia de ${formatWhen(recovery.savedAt)}. Salve para guardar${recovery.originalPath ? " no arquivo original" : ""}.`);
        return true;
      }
      startBackupSession();
      const projectRatio = typeof data.ratio === "string" ? data.ratio : "9:16";
      const recentList = rememberProject({ path, name: typeof data.projectName === "string" && !isUntitled(data.projectName) ? data.projectName : projectFileName(path), ratio: projectRatio,
        openedAt: Date.now(), duration: timelineEndOf({ clips: restoredClips, captions: restoredCaptions }), clips: restoredClips.length });
      setRecent(recentList);
      if (!recentList[0]?.thumb) void refreshThumb(path, restoredClips, restoredMedia);
      return true;
    } catch (error) {
      setNotice(`Não foi possível abrir o projeto: ${String(error)}`);
      return false;
    }
  }

  async function openFromHome() {
    const path = await chooseProjectFile();
    if (path) await openProjectAt(path);
  }

  /** Miniatura para os recentes: um quadro do primeiro clipe (feito pelo ffmpeg, em segundo plano). */
  async function refreshThumb(projectFilePath: string, clipList: TimelineClip[], mediaList: MediaItem[]) {
    if (!inTauri()) return;
    const source = thumbnailSource(clipList, mediaList);
    if (!source) return;
    try {
      const thumb = await invoke<string>("media_thumbnail", { ffmpeg: localStorage.getItem("sve.ffmpegPath") || null, ...source });
      setRecent(setRecentThumb(projectFilePath, thumb));
    } catch { /* sem ffmpeg ou mídia ilegível: fica o ícone */ }
  }

  /** Projeto recente que mudou de lugar: escolhe o arquivo novo e troca na lista. */
  async function locateRecent(project: RecentProject) {
    const path = await chooseProjectFile();
    if (!path) return;
    setRecent(forgetProject(project.path));
    await openProjectAt(path);
  }

  // Fechar a janela com alterações não salvas: pergunta antes.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) {
      const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyRef.current) event.preventDefault(); };
      window.addEventListener("beforeunload", beforeUnload);
      return () => window.removeEventListener("beforeunload", beforeUnload);
    }
    const current = getCurrentWindow();
    const off = current.onCloseRequested((event) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      setUnsaved({ action: "fechar o editor", run: () => { void current.destroy(); } });
    });
    return () => { void off.then((unlisten) => unlisten()); };
  }, []);

  // Grava a cópia de segurança alguns segundos depois da última mudança.
  useEffect(() => {
    if (!dirty || !inTauri() || screen !== "editor") return;
    const timer = setTimeout(() => {
      const snapshot = withAutosaveMeta(createProjectSnapshot(), { originalPath: projectPath, savedAt: Date.now(), projectName });
      invoke("autosave_write", { id: autosaveId, contents: JSON.stringify(snapshot) })
        .then(() => setLastBackup(Date.now()))
        .catch((error) => setNotice(`Não foi possível gravar a cópia de segurança: ${error}`));
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [projectKey, dirty, autosaveId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tela inicial: procura cópias que ficaram para trás (o editor fechou sem salvar).
  useEffect(() => {
    if (screen !== "home" || !inTauri()) return;
    let alive = true;
    (async () => {
      const entries = await invoke<{ id: string; path: string; modifiedMs: number }[]>("autosave_list").catch(() => []);
      const found: Recovery[] = [];
      for (const entry of entries) {
        const contents = await invoke<string>("read_project_file", { path: entry.path }).catch(() => "");
        const recovery = contents ? readRecovery(entry.id, entry.path, entry.modifiedMs, contents) : null;
        if (recovery) found.push(recovery);
      }
      if (alive) setRecoveries(found);
    })();
    return () => { alive = false; };
  }, [screen]);

  // Salvar sozinho no arquivo do projeto (opcional, nas Configurações).
  const lastFileSaveRef = useRef(Date.now());
  const autoFileSaveRef = useRef<() => void>(() => undefined);
  autoFileSaveRef.current = () => {
    const minutes = appSettings().autoSaveMinutes;
    if (!minutes || !projectPath || !dirtyRef.current || unsaved || exportOpen) return;
    if (Date.now() - lastFileSaveRef.current < minutes * 60_000) return;
    void saveProject().then((ok) => { if (ok) setNotice(`Salvo automaticamente às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`); });
  };
  useEffect(() => {
    const timer = setInterval(() => autoFileSaveRef.current(), 15_000);
    return () => clearInterval(timer);
  }, []);

  // ---- Assistente de IA ------------------------------------------------------------
  const editorApi: EditorApi = {
    screen, state: timelineRef.current, media, playhead: playheadRef.current, imageDuration: appSettings().imageDuration, ratio, projectName, projectPath, dirty,
    blockedBy: exportOpen ? "Exportar" : unsaved ? "Salvar as alterações" : assemblyOpen ? "Montagem automática" : silenceClipId ? "Cortar silêncio" : speechOpen ? "Legendas da fala"
      : recordOpen ? "Gravar narração" : cropTarget ? "Cortar mídia" : null,
    startProject: () => startNewProject(),
    edit: (next) => editTimeline(() => next),
    undo: undoEdit,
    setRatio, movePlayhead,
    importPaths: (paths) => importPaths(paths, true),
    listFolder: (folder) => invoke<string[]>("list_media_files", { folder }),
    exists: async (path) => (await invoke<boolean[]>("paths_exist", { paths: [path] }))[0],
    save: saveForAgent,
    startExport: (request) => { setExportRequest(request); setExportOpen(true); },
    analyzeReference, referenceFrames, levels: loadLevels,
    speech: { bytes: MODEL_BYTES, ready: speechReady, download: downloadSpeechModel, cancel: () => { cancelDownload(); cancelSpeech(); },
      transcribe: (ranges, language, progress) => transcribe(ranges, media, language, progress) },
    frame: (at) => frameAt({ state: timelineRef.current, media, ratio, captionStyle }, at),
  };
  editorApiRef.current = editorApi;
  useEffect(() => { localStorage.setItem(AGENT_KEY, agentWanted ? "1" : "0"); void agent.set(agentWanted); }, [agent, agentWanted]);
  useEffect(() => () => { void agent.set(false); }, [agent]);
  const agentApproval = approval && <AgentApproval key={approval.id} approval={approval} />;

  const settingsDialog = settingsOpen && <SettingsDialog section={settingsOpen} agent={{ host: agent, wanted: agentWanted, onToggle: setAgentWanted }} version={appVersion} recentCount={recent.length} onClose={() => setSettingsOpen(false)}
    onResetPanels={resetPanels} onNotice={setNotice}
    onClearRecent={() => { recent.forEach((project) => forgetProject(project.path)); setRecent([]); setNotice("Lista de projetos recentes limpa (os arquivos continuam onde estão)."); }} />;
  const unsavedDialog = unsaved && <UnsavedDialog projectName={projectName} action={unsaved.action} saving={savingBeforeLeave}
    onSave={() => void saveThenLeave()} onDiscard={() => { const { run } = unsaved; setUnsaved(null); removeBackup(autosaveId); run(); }} onCancel={() => setUnsaved(null)} />;

  if (screen === "home") return <>
    <StartScreen version={appVersion} recent={recent} ratio={ratio} onRatioChange={setRatio}
      onNew={() => startNewProject()}
      onAutoAssembly={() => startNewProject(() => void importFolder())}
      onImportMedia={() => startNewProject(() => void (inTauri() ? importMediaFromDisk() : inputRef.current?.click()))}
      onOpenDialog={() => void openFromHome()}
      onOpenRecent={(project) => void openProjectAt(project.path)}
      recoveries={recoveries}
      onRecover={(entry) => void openProjectAt(entry.path, entry)}
      onDiscardRecovery={(entry) => { removeBackup(entry.id); setRecoveries((list) => list.filter((item) => item.id !== entry.id)); }}
      onLocate={(project) => void locateRecent(project)}
      onForget={(project) => setRecent(forgetProject(project.path))}
      onSettings={() => setSettingsOpen("general")} />
    <div className="start-notice">{notice}</div>
    {settingsDialog}
    {unsavedDialog}
    {agentApproval}
  </>;

  // Painéis encaixáveis (Biblioteca e Propriedades): ficam à esquerda ou à direita do centro.
  const libraryPanel = (
    <aside className="media-panel panel">
      <div className="panel-heading dock-handle" onPointerDown={(event) => beginPanelDrag(event, "library")} title="Arraste pelo título para mudar o painel de lugar">
        <div><span className="eyebrow">SEU PROJETO</span><h2>Biblioteca</h2></div>
        <button className="icon-button small" title="Importar mídia do computador" onClick={importMediaFromDisk}><Plus size={18} /></button>
      </div>
      <button className="import-drop" onClick={importMediaFromDisk}>
        <div className="upload-icon"><Import size={20} /></div>
        <strong>Importar arquivos</strong>
        <span>Vídeos, imagens e áudios</span>
        <small>Selecione vários arquivos de uma vez</small>
      </button>
      <div className="library-actions">
        <button className="button secondary compact" onClick={importFolder} title="Importa todos os arquivos de mídia de uma pasta"><FolderInput size={14} /> Importar pasta</button>
        <button className="button secondary compact" onClick={() => setAssemblyOpen(true)} disabled={!media.length} title="Monta a sequência pelos tempos nos nomes dos arquivos"><WandSparkles size={14} /> Montagem automática</button>
      </div>
      <input ref={inputRef} hidden type="file" multiple accept="video/*,image/*,audio/*" onChange={(event) => event.target.files && importFiles(event.target.files)} />
      <div className="media-stats">
        <span><Video size={13} /> {mediaCount.video}</span><span><ImageIcon size={13} /> {mediaCount.image}</span><span><Music2 size={13} /> {mediaCount.audio}</span>
      </div>
      <div className="asset-list">
        {media.length === 0 ? <div className="empty-library"><FolderPlus size={25} /><strong>Sua biblioteca está vazia</strong><span>Importe arquivos para começar a montar seu vídeo.</span></div> :
          media.map((item) => <div key={item.id} className={`asset-row ${selectedId === item.id ? "selected" : ""}`}
            title={item.missing ? undefined : "Arraste para a timeline para colocar onde quiser"}
            onPointerDown={(event) => beginLibraryDrag(event, item)}>
            <button className="asset-main" onClick={() => selectLibraryItem(item)}>
              <div className="asset-thumb">
                {item.kind === "image" ? <img src={item.url} /> : item.kind === "video" ? <Video size={18} /> : <AudioLines size={18} />}
              </div>
              <div className="asset-info"><strong title={item.name}>{item.name}</strong><span>{item.kind.toUpperCase()} · {formatSize(item.size)}</span></div>
            </button>
            <button className="asset-add" title="Adicionar à timeline" onClick={() => addToTimeline(item)}><Plus size={15} /></button>{item.kind !== "audio" && <button className="asset-add" title="Sobreposição: no playhead, por cima do vídeo" onClick={() => addAsOverlay(item)}><Layers size={14} /></button>}{item.missing && <button className="asset-add" title="Relinkar arquivo" onClick={() => relinkMedia(item)}><FolderOpen size={14} /></button>}
            <button className="asset-remove" title="Remover" onClick={() => removeMedia(item)}><X size={14} /></button>
          </div>)
        }
      </div>
      <div className="panel-foot"><Layers3 size={14} /> {media.length} itens na biblioteca</div>
    </aside>
  );
  // Mini-abas do painel Propriedades: uma parte por vez (mídia, enquadrar, animação, transição, legendas).
  const visualClip = selectedClip && mediaOf(selectedClip.mediaId)?.kind !== "audio" ? selectedClip : null;
  const clipTab = propsTab === "frame" || propsTab === "color" || propsTab === "animation" || propsTab === "transition";
  const PROPS_TABS: { id: PropsTab; label: string; full: string; icon: typeof Video; needsClip?: boolean }[] = [
    { id: "media", label: "Mídia", full: "Arquivo selecionado na biblioteca", icon: ImageIcon },
    { id: "text", label: "Texto", full: "Textos, títulos, fontes e modelos prontos", icon: Type },
    { id: "frame", label: "Quadro", full: "Enquadramento, posição e movimento do clipe", icon: Crop, needsClip: true },
    { id: "color", label: "Cor", full: "Correção de cor do clipe", icon: Palette, needsClip: true },
    { id: "animation", label: "Animar", full: "Animação de entrada e saída do clipe", icon: Sparkles, needsClip: true },
    { id: "transition", label: "Transição", full: "Transição do clipe anterior para este", icon: Shuffle, needsClip: true },
    { id: "audio", label: "Áudio", full: "Mixagem: volume, mudo, solo e voz de cada trilha", icon: SlidersHorizontal },
    { id: "captions", label: "Legendas", full: "Legendas e estilo", icon: Captions },
  ];
  const propertiesPanel = (
    <aside className="properties-panel panel">
      <div className="panel-heading dock-handle" onPointerDown={(event) => beginPanelDrag(event, "properties")} title="Arraste pelo título para mudar o painel de lugar"><div><span className="eyebrow">AJUSTES</span><h2>Propriedades</h2></div>
        <button className="icon-button small" title="Configurações do editor (duração das imagens e transições, salvamento, exportação…)"
          onPointerDown={(event) => event.stopPropagation()} onClick={() => setSettingsOpen("general")}><Settings2 size={15} /></button></div>
      <div className="props-tabs" role="tablist" aria-label="Ajustes">
        {PROPS_TABS.map((tab) => <button key={tab.id} role="tab" aria-selected={propsTab === tab.id}
          className={`props-tab ${propsTab === tab.id ? "active" : ""} ${tab.needsClip && !visualClip ? "dim" : ""}`}
          title={tab.needsClip && !visualClip ? `${tab.full} — selecione um clipe de imagem ou vídeo na timeline` : tab.full}
          onClick={() => setPropsTab(tab.id)}><tab.icon size={13} /><span>{tab.label}</span></button>)}
      </div>
      {propsTab === "media" && <>
        {selected ? <div className="properties-content">
          <div className="property-preview">{selected.kind === "image" ? <img src={selected.url} /> : selected.kind === "video" ? <Video size={27} /> : <Music2 size={27} />}</div>
          <span className="eyebrow">ARQUIVO SELECIONADO</span><h3>{selected.name}</h3>
          <div className="property-line"><span>Tipo</span><b>{selected.kind}</b></div>
          <div className="property-line"><span>Tamanho</span><b>{formatSize(selected.size)}</b></div>
          {selected.duration ? <div className="property-line"><span>Duração</span><b>{formatSeconds(selected.duration)}s</b></div> : null}
          <div className="property-line"><span>Formato do projeto</span><b>{ratio}</b></div>
          <button className="button primary full" onClick={() => addToTimeline(selected)}><Plus size={15} /> Adicionar à timeline</button>
          {selected.kind !== "audio" && <button className="button secondary full overlay-add" onClick={() => addAsOverlay(selected)}
            title="Coloca no playhead, numa trilha por cima, menor e centralizada (PNG, GIF, logo, vídeo…)"><Layers size={15} /> Sobreposição no playhead</button>}
        </div> : <div className="properties-empty"><WandSparkles size={25} /><strong>Nada selecionado</strong><span>Escolha um arquivo na biblioteca para ver suas propriedades.</span></div>}
      </>}
      {clipTab && (visualClip ? <EffectsPanel section={propsTab as EffectsSection} clip={visualClip} locked={isLocked(visualClip.trackId)}
        imageClipCount={clips.filter((clip) => mediaOf(clip.mediaId)?.kind === "image").length}
        onChange={updateClipEffects} playhead={playhead} onEditClip={editClipAtPlayhead} onSeek={movePlayhead} onApplyAll={applyMotionToAllImages} onCopyAnimations={copyAnimationsToImages}
        hasPrevious={Boolean(previousAdjacent(visualClip, clips))}
        cutCount={clips.filter((clip) => !isLocked(clip.trackId) && previousAdjacent(clip, clips)).length}
        onApplyTransitionAll={applyTransitionToAllCuts} onMixTransitions={mixTransitionsOnCuts}
        visualClipCount={clips.filter((clip) => !isLocked(clip.trackId) && mediaOf(clip.mediaId)?.kind !== "audio").length}
        onApplyColorAll={applyColorToAll} onApplyLutAll={applyLutToAll} onApplyBackdropAll={applyBackdropToAll} onNotice={setNotice} onOpenCrop={(clipId) => void openCropEditor(clipId)}
        media={(() => { const item = mediaOf(visualClip.mediaId); return item && !item.missing && item.url && (item.kind === "image" || item.kind === "video") ? item : null; })()} />
        : <div className="properties-empty"><Clapperboard size={25} /><strong>{selectedIds.length > 1 ? `${selectedIds.length} clipes selecionados` : "Nenhum clipe selecionado"}</strong>
          <span>{selectedIds.length > 1 ? "Os ajustes valem para um clipe por vez. " : ""}Clique num clipe de imagem ou vídeo na timeline (ou no preview) para ajustar {propsTab === "frame" ? "o enquadramento" : propsTab === "color" ? "a cor" : propsTab === "animation" ? "a animação" : "a transição"}.</span></div>)}
      {propsTab === "text" && <TextPanel clip={selectedClip?.text ? selectedClip : null} locked={selectedClip ? isLocked(selectedClip.trackId) : false}
        onAdd={addText} onChange={updateClipText} onApplyTemplate={applyTextTemplate} onOpenAnimation={() => setPropsTab("animation")} />}
      {propsTab === "audio" && selectedClip?.keys?.volume && <div className="tools-card effects-card">
        <div className="tools-title">Volume do clipe</div>
        <fieldset disabled={isLocked(selectedClip.trackId)} className="effects-fields">
          <CurveFields clip={selectedClip} playhead={playhead} onEditClip={editClipAtPlayhead} onSeek={movePlayhead} channels={["volume"]} />
        </fieldset>
      </div>}
      {propsTab === "audio" && <MixerPanel tracks={tracks} onSetVolume={setTrackVolume} onToggle={toggleTrack} onSetDucking={setTrackDucking} />}
      {propsTab === "captions" && <CaptionsPanel captions={captions} style={captionStyle} onTranscribe={() => { setPlaying(false); setSpeechOpen(true); }} onImport={importCaptions} onExport={exportCaptions} onShift={shiftAllCaptions}
        onClear={clearCaptions} onStyleChange={(change) => setCaptionStyle((style) => ({ ...style, ...change }))} />}
      <input ref={captionInputRef} hidden type="file" accept=".srt,.vtt" onChange={async (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) loadCaptionText(await file.text(), file.name);
      }} />
    </aside>
  );
  const panelOf = (id: PanelId) => id === "library" ? libraryPanel : propertiesPanel;
  const dockColumn = (side: keyof Docks) => docks[side].length > 0 && <div className={`dock-column ${side}`} data-dock={side}>
    {docks[side].map((id) => <Fragment key={id}>{panelOf(id)}</Fragment>)}
  </div>;
  const gridColumns = [docks.left.length ? "var(--left-w, var(--left-default)) 6px" : "", "minmax(360px, 1fr)",
    docks.right.length ? "6px var(--right-w, var(--right-default))" : ""].filter(Boolean).join(" ");

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Clapperboard size={21} /></div>
          <div><strong>social<span>video</span></strong><small>EDITOR <i>BY SOCIAL NEXUS</i></small></div>
        </div>
        <div className="project-title">
          <input aria-label="Nome do projeto" value={projectName} onChange={(event) => setProjectName(event.target.value)} />
          <span className={`saved-dot ${dirty ? "dirty" : ""}`} title={dirty
            ? `Alterações não salvas${lastBackup ? ` · cópia de segurança às ${new Date(lastBackup).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : ""}`
            : "Tudo salvo"}></span>
          <span className={`save-status ${dirty ? "dirty" : ""}`}>{dirty
            ? (lastBackup ? `Não salvo · cópia de segurança às ${new Date(lastBackup).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "Não salvo")
            : "Salvo"}</span>
        </div>
        <div className="top-actions">
          <AgentBadge host={agent} onTurnOff={() => setAgentWanted(false)} onSettings={() => setSettingsOpen("agent")} />
          <button className="button secondary" onClick={goHome} title="Fechar o projeto e voltar à tela inicial"><Home size={16} /> Início</button>
          <button className="button secondary" onClick={openProject} title="Abrir projeto (Ctrl+O)"><FolderOpen size={16} /> Abrir</button>
          <button className="button primary" onClick={() => void saveProject()} title="Salvar (Ctrl+S)"><Save size={16} /> Salvar</button>
          <button className="button secondary" onClick={() => void saveProjectAs()} title="Salvar como (Ctrl+Shift+S)">Salvar como</button>
          <button className="button primary" disabled={!clips.length} onClick={() => setExportOpen(true)} title="Gerar o vídeo final em MP4 (Ctrl+E)"><Download size={16} /> Exportar</button>
          <button className="icon-button" title="Configurações" onClick={() => setSettingsOpen("general")}><Settings2 size={18} /></button>
        </div>
      </header>

      <main className="workspace resizable" ref={workspaceRef} style={{ ...layoutVars, gridTemplateColumns: gridColumns }}>
        {dockColumn("left")}
        {docks.left.length > 0 && <Splitter orientation="vertical" label="Largura da coluna da esquerda" onDrag={(delta) => resizePanel("left", delta)} onEnd={finishResize} onReset={() => resetPanel("left")} />}

        <section className="center-column" ref={centerRef}>
          <div className={`preview-panel panel ${previewExpanded ? "expanded" : ""}`}>
            <div className="panel-heading preview-heading">
              <div><span className="eyebrow">MONITOR DE VÍDEO</span><h2>Pré-visualização</h2></div>
              <div className="preview-tools">
                <div className="segmented" role="tablist" aria-label="O que o preview mostra">
                  <button role="tab" aria-selected={previewMode === "program"} className={previewMode === "program" ? "active" : ""}
                    onClick={() => setPreviewMode("program")} title="Mostra a montagem da timeline no playhead">Timeline</button>
                  <button role="tab" aria-selected={previewMode === "source"} className={previewMode === "source" ? "active" : ""}
                    onClick={() => { setPlaying(false); setPreviewMode("source"); }} disabled={!selected} title="Mostra a mídia selecionada na biblioteca">Mídia</button>
                </div>
                {previewMode === "program" && <div className="preview-zoom" role="group" aria-label="Zoom do preview">
                  <button className="icon-button small" title="Diminuir o zoom do preview (Ctrl + roda do mouse)" disabled={previewZoom <= ZOOM_STEPS[0]}
                    onClick={() => setPreviewZoom((zoom) => nextZoom(zoom, -1))}><ZoomOut size={14} /></button>
                  <button className="preview-zoom-value" title="Clique para caber na área" onClick={() => setPreviewZoom(1)}>{previewZoom === 1 ? "Caber" : `${Math.round(previewZoom * 100)}%`}</button>
                  <button className="icon-button small" title="Aumentar o zoom do preview (Ctrl + roda do mouse)" disabled={previewZoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                    onClick={() => setPreviewZoom((zoom) => nextZoom(zoom, 1))}><ZoomIn size={14} /></button>
                </div>}
                {previewMode === "program" && <div className="guides-menu">
                  <button className={`icon-button small ${guidesOpen ? "on" : ""}`} title="Guias: meio da tela, meios dos objetos, grade e área segura"
                    onClick={() => setGuidesOpen((open) => !open)}><LayoutGrid size={15} /></button>
                  {guidesOpen && <div className="guides-popover" role="dialog" aria-label="Guias do preview">
                    <span className="eyebrow">GUIAS</span>
                    {GUIDE_OPTIONS.map((option) => <label key={option.key} title={option.hint}>
                      <input type="checkbox" checked={guides[option.key]} onChange={(event) => updateGuides({ ...guides, [option.key]: event.target.checked })} /> {option.label}</label>)}
                  </div>}
                </div>}
                <button className={`icon-button small ${previewExpanded ? "on" : ""}`} title={previewExpanded ? "Sair da tela cheia (Esc ou F)" : "Preview em tela cheia (F)"}
                  onClick={() => void toggleFullscreenPreview()}>{previewExpanded ? <Minimize2 size={15} /> : <Expand size={15} />}</button>
                {inTauri() && <button className={`icon-button small ${previewWindowOpen ? "on" : ""}`}
                  title={previewWindowOpen ? "Fechar a janela separada do preview" : "Abrir o preview numa janela separada (para outro monitor)"}
                  onClick={() => void togglePreviewWindow()}><PictureInPicture2 size={15} /></button>}
              </div>
            </div>
            <div className={`preview-stage ${previewZoom !== 1 ? "zoomed" : ""}`} ref={stageRef} onWheel={(event) => {
              if (!(event.ctrlKey || event.metaKey) || previewMode !== "program") return;
              event.preventDefault();
              setPreviewZoom((zoom) => nextZoom(zoom, event.deltaY < 0 ? 1 : -1));
            }}>
              <div className={`preview-canvas ratio-${ratio.replace(":", "-")}`}
                style={previewMode === "program" && canvasSize ? { width: canvasSize.width, height: canvasSize.height, maxWidth: "none", maxHeight: "none", flex: "none" } : undefined}>
                {previewMode === "program"
                  ? <><ProgramMonitor media={media} tracks={tracks} clips={clips} playhead={playhead} playing={playing}
                      frameAspect={aspectOf(ratio)} selectedClipId={selectedClipId} onSelectClip={selectClipFromPreview} onPlacement={updatePlacement} silent={recordingSilent} guides={guides} />
                    <CaptionOverlay captions={captions} playhead={playhead} style={captionStyle} selectedId={selectedCaptionId} onSelect={editCaptionFromPreview}
                      onMove={moveCaptionInPreview} onMoveEnd={(captionId, x, y) => setCaptionMoveChoice({ captionId, x, y })} />
                    {captionMoveChoice && <div className="caption-move-choice" role="dialog" aria-label="Aplicar a nova posição">
                      <span>Posição nova em:</span>
                      <button className="active" onClick={() => setCaptionMoveChoice(null)} title="Só esta legenda fica neste lugar">Só esta</button>
                      <button onClick={moveAllCaptionsTo} title="Todas as legendas passam para este lugar">Todas</button>
                    </div>}</>
                  : !selected ? <div className="preview-empty"><div className="preview-logo"><MonitorPlay size={31} /></div><strong>Seu vídeo começa aqui</strong><span>Selecione um arquivo na biblioteca para visualizar.</span></div> :
                  selected.kind === "image" ? <img className="preview-media" src={selected.url} /> :
                  selected.kind === "video" ? <video key={selected.id} ref={previewVideoRef} className="preview-media" src={selected.url} controls onTimeUpdate={(event) => setPreviewTime(event.currentTarget.currentTime)} onPlay={() => setPreviewPlaying(true)} onPause={() => setPreviewPlaying(false)} onLoadedMetadata={(event) => setPreviewDuration(event.currentTarget.duration || 0)} onDurationChange={(event) => setPreviewDuration(event.currentTarget.duration || 0)} /> :
                  <div className="audio-preview"><AudioLines size={44} /><strong>{selected.name}</strong><audio src={selected.url} controls /></div>}
              </div>
            </div>
            {previewMode === "program"
              ? <div className="preview-transport">
                  <button className="button secondary compact" onClick={togglePlay} disabled={!timelineEnd} title="Reproduzir / pausar (Espaço)">
                    {playing ? <><Pause size={13} /> Pausar</> : <><Play size={13} /> Reproduzir</>}
                  </button>
                  <span className="preview-time">{formatTimecode(playhead)} / {formatTimecode(timelineEnd)}</span>
                  <input aria-label="Posição na timeline" type="range" min={0} max={Math.max(0, timelineEnd)} step={0.01} value={Math.min(playhead, timelineEnd)}
                    onChange={(event) => movePlayhead(Number(event.target.value))} disabled={!timelineEnd} />
                </div>
              : <div className="preview-transport"><button className="button secondary compact" onClick={togglePreviewPlayback} disabled={selected?.kind !== "video"}>{previewPlaying ? "⏸ Pausar" : "▶ Reproduzir"}</button><span className="preview-time">{previewTime.toFixed(1)}s / {previewDuration.toFixed(1)}s</span><input aria-label="Posição do vídeo" type="range" min={0} max={Math.max(0, previewDuration)} step={0.1} value={Math.min(previewTime, previewDuration)} onChange={(event) => seekPreview(Number(event.target.value))} disabled={selected?.kind !== "video" || !previewDuration} /></div>}
            <div className="preview-bottom"><span>{previewMode === "program" ? "Montagem da timeline" : selected ? selected.name : "Nenhuma mídia selecionada"}</span><label className="preview-format" title="Formato do vídeo (dá para trocar a qualquer momento; os clipes se reencaixam no quadro novo)">Formato
              <select value={ratio} onChange={(event) => { setRatio(event.target.value); setNotice(`Formato do vídeo: ${event.target.value}.`); }}>
                {[["9:16", "Shorts, Reels, TikTok"], ["16:9", "YouTube"], ["1:1", "Quadrado"], ["4:5", "Feed vertical"], ["3:4", "Retrato"]].map(([value, label]) =>
                  <option key={value} value={value}>{value} · {label}</option>)}
              </select></label></div>
          </div>
          <Splitter orientation="horizontal" label="Altura da timeline" onDrag={(delta) => resizePanel("timeline", delta)} onEnd={finishResize} onReset={() => resetPanel("timeline")} />

          <Timeline
            media={media}
            tracks={tracks}
            clips={clips}
            captions={captions}
            selectedCaptionId={selectedCaptionId}
            captionsVisible={captionStyle.visible}
            onSelectCaption={selectCaption}
            onUpdateCaption={updateCaption} onResetCaptionPosition={resetCaptionPosition}
            onAddCaption={addCaptionAt}
            onRemoveCaption={removeCaption}
            onToggleCaptions={() => setCaptionStyle((style) => ({ ...style, visible: !style.visible }))}
            selectedIds={selectedIds}
            markers={markers}
            selectedMarkerId={selectedMarkerId}
            onAddMarker={addMarker}
            onSelectMarker={selectMarker}
            onUpdateMarker={updateMarker}
            onRemoveMarker={removeMarker}
            onSelectClips={selectTimelineClips}
            onMoveClips={moveClips}
            onRemoveSelected={removeSelected}
            onCopy={copySelected}
            onGroup={groupSelected}
            onUngroup={ungroupSelected}
            onNudge={nudgeSelected}
            playhead={playhead}
            ratio={ratio}
            canAddClip={Boolean(selected)}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            onUndo={undoEdit}
            onRedo={redoEdit}
            onSplit={splitAtPlayhead}
            onDuplicate={duplicateSelected}
            onRatioChange={setRatio}
            onAddClip={() => selected && addToTimeline(selected)}
            onSelectClip={selectTimelineClip}
            onUpdateClip={updateClip}
            onUpdateClipAudio={updateClipAudio}
            onEditClip={editClipAtPlayhead}
            onOpenVolumeCurve={() => setPropsTab("audio")}
            onSetTrackVolume={setTrackVolume}
            onMoveClip={moveClip}
            onDropMedia={dropMedia}
            onAddTransition={(clipId) => {
              updateClipEffects(clipId, { transition: makeTransition("dissolve", appSettings().transitionDuration) });
              setSelectedClipId(clipId);
              setSelectedCaptionId(null);
              setNotice("Transição “Dissolver” adicionada. Ajuste o tipo e a duração em Propriedades.");
            }}
            onRemoveClip={removeClip}
            ripple={ripple}
            onToggleRipple={toggleRipple}
            onSetTrackHeight={setTrackHeight}
            onSetClipSpeed={setClipSpeed}
            onOpenCrop={(clipId) => void openCropEditor(clipId)}
            onDetachAudio={detachAudio}
            onCutSilence={openSilence}
            onSetVoice={setVoice}
            onRecord={() => { setPlaying(false); setRecordOpen(true); }}
            onRippleTrim={rippleTrimClip}
            onPlayheadChange={movePlayhead}
            onNotice={setNotice}
            onAddTrack={addTrack}
            onRemoveTrack={removeTrack}
            onToggleTrack={toggleTrack}
          />
        </section>
        {docks.right.length > 0 && <Splitter orientation="vertical" label="Largura da coluna da direita" onDrag={(delta) => resizePanel("right", delta)} onEnd={finishResize} onReset={() => resetPanel("right")} />}

        {dockColumn("right")}
      </main>
      <footer className="statusbar"><span><i className="status-dot" /> {notice}</span><span>
        {!sameDocks(docks, DEFAULT_DOCKS) || layout.left || layout.right || layout.timeline
          ? <button className="link-button statusbar-reset" onClick={resetPanels} title="Biblioteca à esquerda, Propriedades à direita, tamanhos padrão">Restaurar painéis</button> : null}
        Social Video Editor · v{appVersion} · Projeto local</span></footer>
      {panelDrag && <div className="dock-drop-overlay">
        {(["left", "right"] as const).map((side) => <div key={side} className={`dock-drop-zone ${side} ${panelDrag.side === side ? "active" : ""}`}
          style={{ ...(workspaceRef.current ? (() => { const r = workspaceRef.current!.getBoundingClientRect(); return { top: r.top, height: r.height, ...(side === "left" ? { left: r.left } : { left: r.right - r.width * 0.35 }), width: r.width * 0.35 }; })() : {}) }}>
          <span>{panelDrag.side === side
            ? `Soltar ${side === "left" ? "à esquerda" : "à direita"}${docks[side].some((id) => id !== panelDrag.id) ? (panelDrag.index === 0 ? " (em cima)" : " (embaixo)") : ""}`
            : side === "left" ? "Esquerda" : "Direita"}</span>
        </div>)}
      </div>}
      {unsavedDialog}
      {settingsDialog}
      {agentApproval}
      {filesOver && <div className="files-over-hint">Solte os arquivos: em qualquer lugar entram na biblioteca; numa trilha da timeline, já entram no ponto onde soltar.</div>}
      {cropTarget && <div className="modal-backdrop crop-backdrop"><div className="crop-modal">
        <CropEditor target={cropTarget} onCancel={() => setCropTarget(null)} onApply={(crop) => { applyCrop(cropTarget.clipId, crop); setCropTarget(null); }} />
      </div></div>}
      {speechOpen && <SpeechDialog sources={speechSources(timeline, media, selectedClipId, (track) => trackLabel(track, tracks))} media={media}
        replaced={(from) => captions.length - placeCaptions(captions, [], from).length} onApply={applySpeech} onClose={() => setSpeechOpen(false)} />}
      {silenceClip && silenceItem && <SilenceDialog clip={silenceClip} item={silenceItem} state={timeline} onApply={cutSilence} onClose={() => setSilenceClipId(null)} />}
      {recordOpen && <RecordPanel onBegin={beginRecording} onFinish={finishRecording} onAbort={abortRecording} onClose={() => setRecordOpen(false)} />}
      {exportOpen && <ExportDialog state={timeline} media={media} captionStyle={captionStyle} ratio={ratio} projectName={projectName} request={exportRequest}
        onClose={() => { exportRequest?.onStatus({ stage: "cancelled" }); setExportRequest(null); setExportOpen(false); }} onNotice={setNotice} />}
      {assemblyOpen && <AssemblyDialog media={media} timelineHasClips={clips.length > 0} onClose={() => setAssemblyOpen(false)} onApply={applyAssembly} />}
    </div>
  );
}
