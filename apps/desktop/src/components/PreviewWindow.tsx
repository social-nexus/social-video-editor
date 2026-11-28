import { useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { MonitorPlay } from "lucide-react";
import ProgramMonitor from "./ProgramMonitor";
import { CaptionOverlay } from "./CaptionsPanel";
import { EVENT_CLOSED, EVENT_EDIT, EVENT_READY, EVENT_STATE, EVENT_TRANSPORT, transportNow, type PreviewEdit, type PreviewProject, type PreviewTransport } from "../lib/previewSync";
import { GUIDES_KEY, loadGuides, type PreviewGuides } from "../lib/guides";
import type { MediaItem } from "../types";

const aspectOf = (ratio: string) => { const [w, h] = ratio.split(":").map(Number); return w > 0 && h > 0 ? w / h : 16 / 9; };

/**
 * Janela separada do preview: mostra a montagem da timeline, sincronizada com a janela principal.
 * Dá para editar como no preview principal (selecionar, mover, aumentar, girar, mover legendas): a principal aplica.
 * Sem som (o som sai da principal). Duplo clique fora do quadro: tela cheia.
 */
export default function PreviewWindow() {
  const [project, setProject] = useState<PreviewProject | null>(null);
  const [transport, setTransport] = useState<PreviewTransport>({ playhead: 0, playing: false, at: Date.now(), end: 0 });
  const [playhead, setPlayhead] = useState(0);
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const [guides, setGuides] = useState<PreviewGuides>(loadGuides);
  /** Legenda arrastada aqui: pergunta "só esta" ou "todas" (como na janela principal). */
  const [captionChoice, setCaptionChoice] = useState<{ x: number; y: number } | null>(null);
  const edit = (payload: PreviewEdit) => void emitTo("main", EVENT_EDIT, payload);

  // As guias ligadas na janela principal valem aqui também.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => { if (event.key === GUIDES_KEY) setGuides(loadGuides()); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    document.title = "Preview — Social Video Editor";
    const offState = listen<PreviewProject>(EVENT_STATE, (event) => setProject(event.payload));
    const offTransport = listen<PreviewTransport>(EVENT_TRANSPORT, (event) => {
      setTransport(event.payload);
      setPlayhead(transportNow(event.payload));
    });
    // Avisa a principal que abriu (ela responde com o projeto e a posição).
    void Promise.all([offState, offTransport]).then(() => emitTo("main", EVENT_READY, null));
    const window = getCurrentWindow();
    const offClose = window.onCloseRequested(() => { void emitTo("main", EVENT_CLOSED, null); });
    return () => { void offState.then((f) => f()); void offTransport.then((f) => f()); void offClose.then((f) => f()); };
  }, []);

  // Enquanto toca, o relógio anda aqui mesmo (a principal corrige de vez em quando).
  useEffect(() => {
    if (!transport.playing) return;
    let frame = 0;
    const tick = () => { setPlayhead(transportNow(transportRef.current)); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [transport.playing]);

  async function toggleFullscreen() {
    const window = getCurrentWindow();
    await window.setFullscreen(!(await window.isFullscreen()));
  }

  const ratio = project?.ratio ?? "16:9";
  const media = (project?.media ?? []).map((item): MediaItem => ({ ...item, file: null }));
  return <div className="preview-window" onDoubleClick={(event) => { if (event.target === event.currentTarget) void toggleFullscreen(); }} title="Duplo clique fora do quadro: tela cheia">
    <div className={`preview-canvas ratio-${ratio.replace(":", "-")}`}>
      {project
        ? <>
            <ProgramMonitor media={media} tracks={project.tracks} clips={project.clips} playhead={playhead} playing={transport.playing}
              frameAspect={aspectOf(ratio)} selectedClipId={project.selectedClipId}
              onSelectClip={(clipId) => edit({ type: "select", clipId })}
              onPlacement={(clipId, placement, gesture) => edit({ type: "place", clipId, placement, gesture })} silent guides={guides} />
            <CaptionOverlay captions={project.captions} playhead={playhead} style={project.captionStyle} selectedId={project.selectedCaptionId}
              onSelect={(captionId) => edit({ type: "caption-select", captionId })}
              onMove={(captionId, x, y, gesture) => { setCaptionChoice(null); edit({ type: "caption-move", captionId, x, y, gesture }); }}
              onMoveEnd={(_captionId, x, y) => setCaptionChoice({ x, y })} />
            {captionChoice && <div className="caption-move-choice" role="dialog" aria-label="Aplicar a nova posição">
              <span>Posição nova em:</span>
              <button className="active" onClick={() => setCaptionChoice(null)} title="Só esta legenda fica neste lugar">Só esta</button>
              <button onClick={() => { edit({ type: "caption-all", ...captionChoice }); setCaptionChoice(null); }} title="Todas as legendas passam para este lugar">Todas</button>
            </div>}
          </>
        : <div className="preview-empty"><div className="preview-logo"><MonitorPlay size={31} /></div><strong>Conectando ao editor…</strong></div>}
    </div>
  </div>;
}
