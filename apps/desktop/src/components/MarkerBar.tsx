import { Bookmark, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useState } from "react";
import { MARKER_COLORS, MAX_MARKER_NAME, neighborMarker } from "../lib/markers";
import { formatSeconds, parseSeconds, roundTime } from "../lib/time";
import type { Marker } from "../types";

type Props = {
  marker: Marker;
  markers: Marker[];
  onChange: (id: string, change: Partial<Marker>, mergeKey?: string) => void;
  onSelect: (marker: Marker) => void;
  onRemove: (id: string) => void;
  onNotice: (message: string) => void;
};

/** Barra do marcador selecionado: nome, cor, tempo e ir para os vizinhos. */
export default function MarkerBar({ marker, markers, onChange, onSelect, onRemove, onNotice }: Props) {
  const [time, setTime] = useState(formatSeconds(marker.time));
  useEffect(() => setTime(formatSeconds(marker.time)), [marker.id, marker.time]);
  const previous = neighborMarker(markers, marker.time, -1), next = neighborMarker(markers, marker.time, 1);

  function commitTime() {
    const value = parseSeconds(time);
    if (!Number.isFinite(value) || value < 0) { setTime(formatSeconds(marker.time)); onNotice("Digite o tempo em segundos, por exemplo 12,5."); return; }
    if (formatSeconds(value) !== formatSeconds(marker.time)) onChange(marker.id, { time: roundTime(value) });
  }

  return <div className="clip-edit-controls marker-edit-controls">
    <span><Bookmark size={12} style={{ color: marker.color }} /> Marcador</span>
    <button className="button secondary compact" title="Marcador anterior (Ctrl+←)" disabled={!previous} onClick={() => previous && onSelect(previous)}><ChevronLeft size={12} /></button>
    <button className="button secondary compact" title="Próximo marcador (Ctrl+→)" disabled={!next} onClick={() => next && onSelect(next)}><ChevronRight size={12} /></button>
    <input className="marker-name-input" type="text" aria-label="Nome do marcador" placeholder="Nome" maxLength={MAX_MARKER_NAME} value={marker.name}
      onChange={(event) => onChange(marker.id, { name: event.target.value }, `marker-name:${marker.id}`)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur(); }} />
    <span className="marker-colors" role="group" aria-label="Cor do marcador">
      {MARKER_COLORS.map((color) => <button key={color.value} className={color.value === marker.color ? "on" : ""} title={color.label} aria-label={color.label}
        aria-pressed={color.value === marker.color} style={{ background: color.value }} onClick={() => { if (color.value !== marker.color) onChange(marker.id, { color: color.value }); }} />)}
    </span>
    <label>Tempo <input type="text" inputMode="decimal" aria-label="Tempo do marcador em segundos" value={time}
      onChange={(event) => setTime(event.target.value)} onBlur={commitTime}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />s</label>
    <button className="button secondary compact" title="Remover o marcador (Del)" onClick={() => onRemove(marker.id)}><X size={12} /> Remover</button>
  </div>;
}
