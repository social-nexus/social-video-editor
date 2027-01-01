import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, ChevronRight, Diamond, Spline } from "lucide-react";
import type { KeyChannel, KeyCurve, TimelineClip } from "../types";
import { cleanCurve, clearKeys, CURVES, hasKeys, keyAt, keyTimes, KEY_CHANNELS, keysOf, moveKeys, SAME_KEY, sameCurve, segmentAt, setCurve, toggleKey } from "../lib/keyframes";
import { formatTimecode, roundTime } from "../lib/time";

/** Muda um clipe no instante do playhead (`t` = segundos desde o começo dele). `gesture` junta um arraste num só passo de desfazer. */
export type EditClip = (clipId: string, edit: (clip: TimelineClip, t: number) => TimelineClip, gesture?: string) => void;

export type KeyframeProps = { clip: TimelineClip; playhead: number; onEditClip: EditClip; onSeek: (seconds: number) => void };

/** Instante do playhead dentro do clipe, ou null se ele está fora. */
export const timeInClip = (clip: TimelineClip, playhead: number) => {
  const t = playhead - clip.start;
  return t >= -1e-6 && t <= clip.duration + 1e-6 ? Math.max(0, t) : null;
};

const labelOf = (channel: KeyChannel) => KEY_CHANNELS.find((entry) => entry.id === channel)!.label;

/** ‹ ◆ › : vai ao keyframe anterior, põe ou tira um no playhead, vai ao próximo. */
export function KeyButton({ clip, channel, playhead, onEditClip, onSeek }: KeyframeProps & { channel: KeyChannel }) {
  const t = timeInClip(clip, playhead), at = playhead - clip.start, keys = keysOf(clip, channel).filter((key) => key.t >= 0 && key.t <= clip.duration);
  const before = [...keys].reverse().find((key) => key.t < at - SAME_KEY), after = keys.find((key) => key.t > at + SAME_KEY);
  const here = t !== null && Boolean(keyAt(clip, channel, t)), name = labelOf(channel).toLowerCase();
  return <span className={`key-button ${keysOf(clip, channel).length ? "on" : ""}`}>
    <button type="button" disabled={!before} title="Keyframe anterior" aria-label={`Keyframe anterior de ${name}`} onClick={() => before && onSeek(clip.start + before.t)}><ChevronLeft size={11} /></button>
    <button type="button" className={`key-diamond ${here ? "here" : ""}`} disabled={t === null} aria-pressed={here} aria-label={`Keyframe de ${name}`}
      title={t === null ? "Ponha o playhead em cima do clipe" : here ? `Tirar o keyframe de ${name} deste instante` : `Keyframe de ${name}: guarda o valor deste instante`}
      onClick={() => onEditClip(clip.id, (current, time) => toggleKey(current, channel, time))}><Diamond size={11} fill={here ? "currentColor" : "none"} /></button>
    <button type="button" disabled={!after} title="Próximo keyframe" aria-label={`Próximo keyframe de ${name}`} onClick={() => after && onSeek(clip.start + after.t)}><ChevronRight size={11} /></button>
  </span>;
}

/** Curva de um trecho: uma pronta, ou ajustada puxando as duas alças do desenho. */
export function CurveFields({ clip, playhead, onEditClip, channels }: KeyframeProps & { channels: KeyChannel[] }) {
  const [picked, setPicked] = useState<KeyChannel | null>(null);
  const gestures = useRef(0);
  if (!hasKeys(clip, channels)) return null;
  const ready = channels.filter((channel) => keysOf(clip, channel).length > 1);
  const t = timeInClip(clip, playhead);
  const channel = picked && ready.includes(picked) ? picked : ready.find((entry) => t !== null && segmentAt(keysOf(clip, entry), t)) ?? ready[0];
  const segment = channel && t !== null ? segmentAt(keysOf(clip, channel), t) : null;
  const curve = segment?.from.c;
  const preset = curve && CURVES.find((entry) => sameCurve(entry.curve, curve))?.id;
  const apply = (next: KeyCurve, gesture?: string) => onEditClip(clip.id, (current) => setCurve(current, channel, segment!.from, next), gesture);

  return <div className="curve-fields">
    <div className="tools-title small"><Spline size={13} /> Curva entre os keyframes</div>
    {!ready.length ? <p className="captions-hint">Falta o segundo keyframe: mova o playhead e mude o valor. O editor cria o keyframe sozinho.</p> : <>
      {ready.length > 1 && <div className="mix-chips">{ready.map((entry) => <button key={entry} type="button" aria-pressed={entry === channel}
        className={`mix-chip ${entry === channel ? "on" : ""}`} onClick={() => setPicked(entry)}>{labelOf(entry)}</button>)}</div>}
      {!segment || !curve ? <p className="captions-hint">Ponha o playhead entre dois keyframes de {labelOf(channel).toLowerCase()} para escolher a curva.</p> : <>
        <label className="caption-setting"><span>Curva</span>
          <select value={preset ?? "custom"} aria-label="Curva do trecho" onChange={(event) => { const chosen = CURVES.find((entry) => entry.id === event.target.value); if (chosen) apply(chosen.curve); }}>
            {CURVES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            {!preset && <option value="custom">Ajustada</option>}
          </select></label>
        {curve !== "hold" && <CurveGraph curve={curve} onStart={() => { gestures.current++; }} onChange={(next) => apply(next, `curve:${clip.id}:${gestures.current}`)} />}
        <p className="captions-hint">{labelOf(channel)}: de {formatTimecode(clip.start + segment.from.t)} a {formatTimecode(clip.start + segment.to.t)}.{curve !== "hold" ? " Puxe as bolinhas para ajustar." : ""}</p>
        {keysOf(clip, channel).length > 2 && <button type="button" className="button secondary compact full-width" onClick={() => onEditClip(clip.id, (current) => setCurve(current, channel, null, curve))}>
          Usar em todos os trechos de {labelOf(channel).toLowerCase()}</button>}
      </>}
    </>}
    <button type="button" className="link-button" title="Fica o valor deste instante no clipe todo. Ctrl+Z desfaz." onClick={() => onEditClip(clip.id, (current, time) => clearKeys(current, channels, time))}>
      {channels.length > 1 ? "Tirar os keyframes do clipe" : `Tirar os keyframes de ${labelOf(channels[0]).toLowerCase()}`}</button>
  </div>;
}

/** Desenho da curva: tempo na horizontal, caminho andado na vertical (pode passar do 100% e voltar). */
const GRAPH = { width: 200, height: 130, left: 14, right: 14, top: 36, bottom: 28 };
function CurveGraph({ curve, onStart, onChange }: { curve: [number, number, number, number]; onStart: () => void; onChange: (curve: KeyCurve) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const dragging = useRef<0 | 2 | null>(null);
  const w = GRAPH.width - GRAPH.left - GRAPH.right, h = GRAPH.height - GRAPH.top - GRAPH.bottom;
  const X = (value: number) => GRAPH.left + value * w, Y = (value: number) => GRAPH.top + (1 - value) * h;
  const [x1, y1, x2, y2] = curve;

  function move(event: ReactPointerEvent) {
    if (dragging.current === null || !ref.current) return;
    const box = ref.current.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width * GRAPH.width - GRAPH.left) / w, y = 1 - ((event.clientY - box.top) / box.height * GRAPH.height - GRAPH.top) / h;
    const next = [...curve] as [number, number, number, number];
    next[dragging.current] = x;
    // Até onde o desenho alcança.
    next[dragging.current + 1] = Math.min(1 + (GRAPH.top - 6) / h, Math.max(-(GRAPH.bottom - 6) / h, y));
    onChange(cleanCurve(next));
  }
  const handle = (index: 0 | 2, x: number, y: number) => <circle className="curve-handle" cx={X(x)} cy={Y(y)} r={6} aria-label={index ? "Alça do fim" : "Alça do começo"}
    onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); dragging.current = index; onStart(); ref.current!.setPointerCapture(event.pointerId); }} />;
  const stop = () => { dragging.current = null; };
  return <svg ref={ref} className="curve-graph" viewBox={`0 0 ${GRAPH.width} ${GRAPH.height}`} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}>
    <rect x={X(0)} y={Y(1)} width={w} height={h} />
    <line x1={X(0)} y1={Y(0)} x2={X(x1)} y2={Y(y1)} />
    <line x1={X(1)} y1={Y(1)} x2={X(x2)} y2={Y(y2)} />
    <path d={`M${X(0)} ${Y(0)} C${X(x1)} ${Y(y1)} ${X(x2)} ${Y(y2)} ${X(1)} ${Y(1)}`} />
    {handle(0, x1, y1)}{handle(2, x2, y2)}
  </svg>;
}

/** Losangos dos keyframes em cima do clipe na timeline: clique leva o playhead até ele, arrastar muda o instante. */
export function KeyMarks({ clip, duration, shift, pps, locked, playhead, onSelect, onSeek, onEditClip }: {
  clip: TimelineClip; duration: number; shift: number; pps: number; locked: boolean; playhead: number; onSelect: () => void; onSeek: (seconds: number) => void; onEditClip: EditClip;
}) {
  const [drag, setDrag] = useState<{ from: number; to: number; startX: number; moved: boolean } | null>(null);
  const names = (t: number) => KEY_CHANNELS.filter((entry) => keyAt(clip, entry.id, t)).map((entry) => entry.label.toLowerCase()).join(", ");
  // `duration` e `shift` seguem a borda do clipe enquanto ela é arrastada.
  return <>{keyTimes({ ...clip, duration: Math.max(duration, clip.duration) }).filter((t) => t + shift >= -1e-6 && t + shift <= duration + 1e-6).map((t) => {
    const now = drag?.from === t ? drag.to : t;
    return <i key={t} className={`key-mark ${Math.abs(clip.start + now - playhead) < SAME_KEY ? "here" : ""}`} style={{ left: (now + shift) * pps }}
      title={`Keyframe de ${names(t)} em ${formatTimecode(clip.start + now)}${locked ? "" : ". Arraste para mudar o instante"}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ from: t, to: t, startX: event.clientX, moved: false });
      }}
      onPointerMove={(event) => {
        if (!drag || drag.from !== t || locked) return;
        const dx = event.clientX - drag.startX;
        if (!drag.moved && Math.abs(dx) < 3) return;
        let to = t + dx / pps;
        // Ímã no playhead (Alt desliga).
        if (!event.altKey && Math.abs(clip.start + to - playhead) * pps < 6) to = playhead - clip.start;
        setDrag({ ...drag, moved: true, to: roundTime(Math.min(clip.duration, Math.max(0, to))) });
      }}
      onPointerUp={() => {
        if (!drag || drag.from !== t) return;
        setDrag(null);
        onSelect();
        if (!drag.moved) onSeek(roundTime(clip.start + t));
        else if (drag.to !== t) { onEditClip(clip.id, (current) => moveKeys(current, t, drag.to)); onSeek(roundTime(clip.start + drag.to)); }
      }}
      onPointerCancel={() => setDrag(null)} />;
  })}</>;
}
