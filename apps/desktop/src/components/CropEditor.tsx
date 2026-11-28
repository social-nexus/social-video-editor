import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Crop, RotateCcw } from "lucide-react";
import type { ClipCrop } from "../types";
import { centeredCrop, cleanCrop, CROP_RATIOS, dragCrop, FULL_CROP, isFullCrop, type CropHandle } from "../lib/crop";

export type CropTarget = {
  clipId: string;
  name: string;
  url: string;
  kind: "image" | "video";
  crop: ClipCrop | null;
  /** Formato do projeto (ex.: "9:16"), para o atalho "do projeto". */
  projectRatio: string;
  /** Vídeo: trecho usado pelo clipe (segundos da mídia), para escolher o quadro de referência. */
  range?: { start: number; end: number };
};

const GUIDES_KEY = "sve.cropGuides";
type CropGuides = { grid: boolean; center: boolean };
const loadCropGuides = (): CropGuides => { try { return { grid: true, center: true, ...JSON.parse(localStorage.getItem(GUIDES_KEY) ?? "{}") }; } catch { return { grid: true, center: true }; } };

const ratioOf = (text: string) => { const [w, h] = text.split(":").map(Number); return w > 0 && h > 0 ? w / h : null; };
const HANDLES: CropHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/**
 * Editor de corte: escolhe o pedaço da imagem/vídeo que aparece no clipe (a mídia original não muda).
 * Arraste o retângulo ou as alças; proporções prontas, grade dos terços, linhas do meio e o tamanho em pixels.
 */
export default function CropEditor({ target, onApply, onCancel }: { target: CropTarget; onApply: (crop: ClipCrop | null) => void; onCancel: () => void }) {
  const [crop, setCrop] = useState<ClipCrop>(target.crop ?? FULL_CROP);
  const [ratioId, setRatioId] = useState("free");
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [guides, setGuides] = useState<CropGuides>(loadCropGuides);
  const [time, setTime] = useState(target.range?.start ?? 0);
  const areaRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<{ handle: CropHandle; x: number; y: number; start: ClipCrop } | null>(null);

  useEffect(() => { setCrop(target.crop ?? FULL_CROP); setRatioId("free"); }, [target]);
  useEffect(() => {
    const element = areaRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setArea({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (videoRef.current && Math.abs(videoRef.current.currentTime - time) > 0.01) videoRef.current.currentTime = time; }, [time]);
  const setGuide = (change: Partial<CropGuides>) => setGuides((current) => { const next = { ...current, ...change }; localStorage.setItem(GUIDES_KEY, JSON.stringify(next)); return next; });

  const mediaAspect = natural ? natural.width / natural.height : 16 / 9;
  const ratios = [...CROP_RATIOS, { id: "project", label: `Do projeto (${target.projectRatio})`, ratio: ratioOf(target.projectRatio) }];
  const ratio = ratios.find((entry) => entry.id === ratioId)?.ratio ?? null;
  // Mídia encaixada na área do editor (com uma margem para as alças).
  const margin = 24;
  const fitW = Math.max(10, Math.min(area.width - margin * 2, (area.height - margin * 2) * mediaAspect));
  const view = { width: fitW, height: fitW / mediaAspect };

  function chooseRatio(id: string) {
    setRatioId(id);
    const next = ratios.find((entry) => entry.id === id)?.ratio;
    if (next) setCrop(centeredCrop(mediaAspect, next));
  }

  function begin(event: ReactPointerEvent<HTMLElement>, handle: CropHandle) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = { handle, x: event.clientX, y: event.clientY, start: crop };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function move(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    setCrop(dragCrop(drag.start, drag.handle, (event.clientX - drag.x) / view.width, (event.clientY - drag.y) / view.height, mediaAspect, ratio));
  }
  const end = () => { dragRef.current = null; };

  const px = natural ? { w: Math.round(crop.w * natural.width), h: Math.round(crop.h * natural.height), x: Math.round(crop.x * natural.width), y: Math.round(crop.y * natural.height) } : null;
  const box = { left: crop.x * view.width, top: crop.y * view.height, width: crop.w * view.width, height: crop.h * view.height };

  return <div className="crop-editor">
    <div className="crop-head">
      <span className="crop-title"><Crop size={15} /> Cortar · <b title={target.name}>{target.name}</b></span>
      <div className="crop-ratios" role="radiogroup" aria-label="Proporção do corte">
        {ratios.map((entry) => <button key={entry.id} role="radio" aria-checked={ratioId === entry.id}
          className={`mix-chip ${ratioId === entry.id ? "on" : ""}`} disabled={entry.id === "project" && !entry.ratio} onClick={() => chooseRatio(entry.id)}>{entry.label}</button>)}
      </div>
      <div className="crop-guides">
        <label title="Grade dos terços dentro do corte"><input type="checkbox" checked={guides.grid} onChange={(event) => setGuide({ grid: event.target.checked })} /> Grade</label>
        <label title="Linhas do meio da mídia e do corte"><input type="checkbox" checked={guides.center} onChange={(event) => setGuide({ center: event.target.checked })} /> Meio</label>
      </div>
    </div>

    <div className="crop-area" ref={areaRef}>
      <div className="crop-media" style={{ width: view.width, height: view.height }} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        {target.kind === "image"
          ? <img src={target.url} alt="" draggable={false} onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
          : <video ref={videoRef} src={target.url} muted preload="auto" playsInline
              onLoadedMetadata={(event) => { setNatural({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight }); event.currentTarget.currentTime = time; }} />}
        {guides.center && <>
          <div className="crop-line media v" style={{ left: view.width / 2 }} />
          <div className="crop-line media h" style={{ top: view.height / 2 }} />
        </>}
        {/* Escurece o que fica fora do corte (num quadro próprio, para as alças não serem cortadas na borda). */}
        <div className="crop-dim"><div style={box} /></div>
        <div className="crop-box" style={box} onPointerDown={(event) => begin(event, "move")}>
          {guides.grid && <>
            <div className="crop-line grid v" style={{ left: "33.333%" }} /><div className="crop-line grid v" style={{ left: "66.666%" }} />
            <div className="crop-line grid h" style={{ top: "33.333%" }} /><div className="crop-line grid h" style={{ top: "66.666%" }} />
          </>}
          {guides.center && <><div className="crop-line center v" style={{ left: "50%" }} /><div className="crop-line center h" style={{ top: "50%" }} /></>}
          {HANDLES.map((handle) => <span key={handle} className={`crop-handle ${handle}`} onPointerDown={(event) => begin(event, handle)} />)}
          {px && <span className="crop-size">{px.w} × {px.h} px</span>}
        </div>
      </div>
    </div>

    <div className="crop-foot">
      {target.kind === "video" && target.range && <label className="crop-time" title="Quadro de referência (não muda o clipe)">Quadro
        <input type="range" min={target.range.start} max={Math.max(target.range.start, target.range.end - 0.05)} step={0.04} value={time}
          onChange={(event) => setTime(Number(event.target.value))} /></label>}
      {px && <span className="crop-info">Posição {px.x}, {px.y} · mídia {natural!.width} × {natural!.height} px</span>}
      <div className="crop-actions">
        <button className="button secondary compact" onClick={() => { setCrop(FULL_CROP); setRatioId("free"); }} disabled={isFullCrop(crop)}><RotateCcw size={12} /> Mídia inteira</button>
        <button className="button secondary" onClick={onCancel}>Cancelar</button>
        <button className="button primary" onClick={() => onApply(isFullCrop(crop) ? null : cleanCrop(crop))}>Aplicar corte</button>
      </div>
    </div>
  </div>;
}
