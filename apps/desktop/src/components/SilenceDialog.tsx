import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { AudioLines, Loader2, Pause, Play, Scissors, X } from "lucide-react";
import { clipVolume } from "../lib/audio";
import { loadLevels } from "../lib/loudness";
import { clipLevels, DEFAULT_SILENCE, findSilences, LEVELS_PER_SECOND, linkedClips, suggestThreshold, THRESHOLD_RANGE, totalOf, type TimeRange } from "../lib/silence";
import { formatSeconds, formatTimecode, roundTime } from "../lib/time";
import { clipSpeed } from "../lib/timeline";
import type { MediaItem, TimelineClip, TimelineState } from "../types";

const SETTINGS_KEY = "sve.silence";
const VIEW_HEIGHT = 150;
const FLOOR_DB = -72;

export type SilenceCut = { cuts: TimeRange[]; allTracks: boolean; follow: boolean };
type Saved = { minSilence: number; padding: number; allTracks: boolean; follow: boolean };

function loadSaved(): Saved {
  const base: Saved = { ...DEFAULT_SILENCE, allTracks: false, follow: true };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    const number = (value: unknown, min: number, max: number, fallback: number) => typeof value === "number" && value >= min && value <= max ? value : fallback;
    return { minSilence: number(saved.minSilence, 0.1, 3, base.minSilence), padding: number(saved.padding, 0, 0.5, base.padding),
      allTracks: saved.allTracks === true, follow: saved.follow !== false };
  } catch { return base; }
}

type Props = {
  clip: TimelineClip;
  item: MediaItem;
  state: TimelineState;
  onApply: (result: SilenceCut) => void;
  onClose: () => void;
};

/** Cortar silêncio: mostra o som do clipe com as pausas marcadas, deixa ajustar e ouvir, e só então corta. */
export default function SilenceDialog({ clip, item, state, onApply, onClose }: Props) {
  const [levels, setLevels] = useState<Float32Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [threshold, setThreshold] = useState(-40);
  /** Pausas que o usuário clicou para manter (pelo começo delas). */
  const [kept, setKept] = useState<Set<number>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [scroll, setScroll] = useState(0);
  const [viewWidth, setViewWidth] = useState(800);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const speed = clipSpeed(clip), duration = clip.duration;

  const set = (change: Partial<Saved>) => {
    const next = { ...saved, ...change };
    setSaved(next);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    if (change.minSilence !== undefined || change.padding !== undefined) setKept(new Set());
  };
  const changeThreshold = (value: number) => { setThreshold(value); setKept(new Set()); };

  useEffect(() => {
    let alive = true;
    loadLevels(item).then((all) => {
      if (!alive) return;
      const own = clipLevels(all, clip);
      if (!own.length || own.every((value) => value <= -89)) { setError("Este clipe não tem som para analisar."); return; }
      setLevels(own);
      setThreshold(suggestThreshold(own));
    }).catch((reason) => { if (alive) setError(`Não foi possível ler o som: ${reason?.message ?? reason}`); });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const found = useMemo(() => levels ? findSilences(levels, duration, speed, { threshold, minSilence: saved.minSilence, padding: saved.padding }) : [],
    [levels, duration, speed, threshold, saved.minSilence, saved.padding]);
  const cuts = useMemo(() => found.filter((range) => !kept.has(range.start)), [found, kept]);
  const removed = totalOf(cuts);
  const everything = removed > duration - 0.1;

  const linked = useMemo(() => linkedClips(clip, state.clips), [clip, state.clips]);
  const lockedTracks = new Set(state.tracks.filter((track) => track.locked).map((track) => track.id));
  const lockedLinked = linked.some((entry) => lockedTracks.has(entry.trackId));

  // ---- Desenho do som -------------------------------------------------------------
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const observer = new ResizeObserver(() => setViewWidth(view.clientWidth));
    observer.observe(view);
    return () => observer.disconnect();
  }, [levels]);

  const pxPerSecond = viewWidth * zoom / duration;
  useEffect(() => {
    const canvas = canvasRef.current, context = canvas?.getContext("2d");
    if (!canvas || !context || !levels) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(viewWidth * ratio);
    canvas.height = Math.round(VIEW_HEIGHT * ratio);
    context.scale(ratio, ratio);
    const x = (time: number) => time * pxPerSecond - scroll;
    const y = (db: number) => VIEW_HEIGHT * (1 - Math.max(0, Math.min(1, (db - FLOOR_DB) / -FLOOR_DB)));
    const cutAt = (time: number) => cuts.some((range) => time >= range.start && time < range.end);
    for (const range of found) {
      context.fillStyle = kept.has(range.start) ? "rgba(161, 161, 170, .12)" : "rgba(239, 68, 68, .28)";
      context.fillRect(x(range.start), 0, Math.max(1, (range.end - range.start) * pxPerSecond), VIEW_HEIGHT);
    }
    const perPixel = LEVELS_PER_SECOND * speed / pxPerSecond;
    for (let pixel = 0; pixel < viewWidth; pixel++) {
      const from = Math.floor((pixel + scroll) * perPixel), to = Math.max(from + 1, Math.floor((pixel + 1 + scroll) * perPixel));
      let db = -90;
      for (let index = from; index < to && index < levels.length; index++) if (levels[index] > db) db = levels[index];
      context.fillStyle = cutAt((pixel + scroll) / pxPerSecond) ? "#7f4a55" : "#5eead4";
      const top = y(db);
      context.fillRect(pixel, top, 1, VIEW_HEIGHT - top);
    }
    context.strokeStyle = "#facc15";
    context.setLineDash([5, 4]);
    context.beginPath();
    context.moveTo(0, y(threshold));
    context.lineTo(viewWidth, y(threshold));
    context.stroke();
  }, [levels, found, cuts, kept, viewWidth, pxPerSecond, scroll, threshold, speed]);

  // ---- Ouvir pulando os cortes ----------------------------------------------------
  const cutsRef = useRef(cuts);
  cutsRef.current = cuts;
  useEffect(() => {
    const audio = audioRef.current;
    if (!playing || !audio) return;
    let frame = 0;
    const tick = () => {
      const at = (audio.currentTime - clip.inPoint) / speed;
      const cut = cutsRef.current.find((range) => at >= range.start && at < range.end - 0.01);
      if (at >= duration - 0.01 || (cut && cut.end >= duration - 0.01)) { audio.pause(); setPlaying(false); setPosition(0); return; }
      if (cut && !audio.seeking) audio.currentTime = clip.inPoint + cut.end * speed;
      setPosition(Math.max(0, cut ? cut.end : at));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); audio.pause(); };
  }, [playing]); // eslint-disable-line react-hooks/exhaustive-deps

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) { setPlaying(false); return; }
    audio.playbackRate = speed;
    audio.volume = Math.min(1, clipVolume(clip) || 1);
    audio.currentTime = clip.inPoint + position * speed;
    audio.play().then(() => setPlaying(true)).catch(() => setError("Não foi possível tocar este som."));
  }

  function pickAt(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return;
    const time = Math.min(duration, Math.max(0, (event.clientX - event.currentTarget.getBoundingClientRect().left + scroll) / pxPerSecond));
    const range = found.find((entry) => time >= entry.start && time < entry.end);
    if (range) {
      setKept((current) => { const next = new Set(current); if (!next.delete(range.start)) next.add(range.start); return next; });
      return;
    }
    setPosition(time);
    if (audioRef.current) audioRef.current.currentTime = clip.inPoint + time * speed;
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const slider = (label: string, hint: string, value: number, min: number, max: number, step: number, unit: string, change: (value: number) => void) =>
    <label className="silence-slider" title={hint}><span>{label}</span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(event) => change(Number(event.target.value))} />
      <b className="mono">{formatSeconds(value)}{unit}</b></label>;

  return <div className="modal-backdrop">
    <div className="modal silence-modal" role="dialog" aria-label="Cortar silêncio">
      <div className="modal-head"><div><span className="eyebrow">EDIÇÃO AUTOMÁTICA</span><h2>Cortar silêncio</h2></div>
        <button className="icon-button small" title="Fechar" onClick={onClose}><X size={15} /></button></div>

      {error ? <p className="silence-message">{error}</p>
        : !levels ? <p className="silence-message"><Loader2 size={15} className="spin" /> Lendo o som de “{item.name}”…</p>
        : <div className="silence-body">
          <div className="silence-view" ref={viewRef} onScroll={(event) => setScroll(event.currentTarget.scrollLeft)}>
            <div style={{ width: viewWidth * zoom }}>
              <canvas ref={canvasRef} style={{ width: viewWidth, height: VIEW_HEIGHT }} onPointerDown={pickAt} />
              <div className="silence-head" style={{ left: position * pxPerSecond }} />
            </div>
          </div>
          <div className="silence-tools">
            <button className="button secondary compact" onClick={togglePlay}>{playing ? <><Pause size={12} /> Pausar</> : <><Play size={12} /> Ouvir com os cortes</>}</button>
            <span className="mono">{formatTimecode(Math.round(position * 10) / 10)}</span>
            <label>Zoom <input type="range" aria-label="Zoom do som" min={1} max={Math.max(2, Math.ceil(duration / 5))} step={0.5} value={zoom} onChange={(event) => setZoom(Number(event.target.value))} /></label>
            <span className="silence-legend"><i className="cut" /> sai <i className="kept" /> pausa mantida · clique numa pausa para manter ou cortar</span>
          </div>
          <div className="silence-sliders">
            {slider("Volume do silêncio", "Tudo que estiver abaixo da linha amarela conta como silêncio. Mais alto = corta mais.", threshold, THRESHOLD_RANGE.min, THRESHOLD_RANGE.max, 1, " dB", changeThreshold)}
            <button className="button secondary compact" title="Volta ao valor calculado para esta gravação" onClick={() => changeThreshold(suggestThreshold(levels))}><AudioLines size={12} /> Automático</button>
            {slider("Pausa mínima", "Pausas mais curtas que isso ficam como estão.", saved.minSilence, 0.1, 3, 0.05, " s", (minSilence) => set({ minSilence }))}
            {slider("Respiro", "Quanto de silêncio sobra antes e depois de cada fala.", saved.padding, 0, 0.5, 0.01, " s", (padding) => set({ padding }))}
          </div>
          <div className="silence-scope">
            <label><input type="radio" name="silence-scope" checked={!saved.allTracks} onChange={() => set({ allTracks: false })} />
              <span>Cortar {linked.length > 1 ? linked.length === 2 ? "este clipe e o que está ligado a ele (grupo ou som separado)" : `este clipe e os ${linked.length - 1} ligados a ele (grupo ou som separado)` : "este clipe"}<small>O que vem depois na mesma trilha volta para fechar os buracos. Música e outras trilhas não mudam.</small></span></label>
            <label><input type="radio" name="silence-scope" checked={saved.allTracks} onChange={() => set({ allTracks: true })} />
              <span>Cortar todas as trilhas no mesmo ponto<small>Mantém tudo em sincronia, mas também corta a música de fundo. Trilhas travadas não mudam.</small></span></label>
            {(state.captions.length > 0 || Boolean(state.markers?.length)) && <label><input type="checkbox" checked={saved.follow} onChange={(event) => set({ follow: event.target.checked })} />
              <span>Legendas e marcadores acompanham os cortes</span></label>}
            {lockedLinked && <p className="silence-warning">Um clipe ligado a este está numa trilha travada e vai perder a sincronia.</p>}
          </div>
        </div>}

      <div className="modal-foot">
        <span>{!levels || error ? "" : everything ? "Tudo está contando como silêncio. Abaixe o volume do silêncio."
          : cuts.length ? <><b>{cuts.length} pausa(s)</b> · sai {formatSeconds(Math.round(removed * 10) / 10)} s · o clipe vai de {formatTimecode(Math.round(duration * 10) / 10)} para {formatTimecode(Math.round((duration - removed) * 10) / 10)}</>
          : "Nenhuma pausa com estes ajustes."}</span>
        <div>
          <button className="button secondary" onClick={onClose}>Cancelar</button>
          <button className="button primary" disabled={!cuts.length || everything}
            onClick={() => onApply({ cuts: cuts.map((range) => ({ start: roundTime(range.start + clip.start), end: roundTime(range.end + clip.start) })), allTracks: saved.allTracks, follow: saved.follow })}>
            <Scissors size={14} /> Cortar</button>
        </div>
      </div>
      <audio ref={audioRef} src={item.url} preload="auto" />
    </div>
  </div>;
}
