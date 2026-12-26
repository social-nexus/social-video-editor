import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Captions, Download, Loader2, Pause, Play, Replace, Trash2, X } from "lucide-react";
import { retimeCaption } from "../lib/captionTimes";
import { buildSpeechCaptions, CAPTION_SIZES, speechRanges, wordsOfCaptions, wordsOnTimeline, type SpeechSource } from "../lib/speech";
import type { SpeechWord } from "../lib/speechCore";
import { cancelDownload, cancelSpeech, downloadModel, inTauri, MODEL_BYTES, removeModel, transcribe, useSpeechModel } from "../lib/speechStore";
import { formatTimecode } from "../lib/time";
import { clipSpeed } from "../lib/timeline";
import type { Caption, MediaItem, TimelineClip } from "../types";

const SETTINGS_KEY = "sve.speech";
const LANGUAGES = [{ id: "pt", label: "Português" }, { id: "en", label: "Inglês" }, { id: "es", label: "Espanhol" }, { id: "", label: "Descobrir sozinho" }];
type Saved = { language: string; size: string };
function loadSaved(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    return { language: LANGUAGES.some((entry) => entry.id === saved.language) ? saved.language : "pt", size: CAPTION_SIZES.some((entry) => entry.id === saved.size) ? saved.size : "medium" };
  } catch { return { language: "pt", size: "medium" }; }
}
const lettersOf = (size: string) => CAPTION_SIZES.find((entry) => entry.id === size)!.letters;
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
/** Abaixo disso o modelo costuma ter errado: a legenda aparece marcada para conferir. */
const UNSURE = 0.5;

type Props = {
  sources: SpeechSource[];
  media: MediaItem[];
  /** Quantas legendas do projeto estão no trecho escolhido e serão trocadas. */
  replaced: (clips: TimelineClip[]) => number;
  onApply: (captions: Caption[], clips: TimelineClip[]) => void;
  onClose: () => void;
};

/** Legendas automáticas: escolhe o que ouvir, transcreve neste computador e deixa revisar antes de usar. */
export default function SpeechDialog({ sources, media, replaced, onApply, onClose }: Props) {
  const model = useSpeechModel();
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? "");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Caption[] | null>(null);
  const [doubts, setDoubts] = useState<SpeechWord[]>([]);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [find, setFind] = useState(""), [swap, setSwap] = useState("");
  const audioRef = useRef<HTMLAudioElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const source = sources.find((entry) => entry.id === sourceId) ?? sources[0];
  const working = progress !== null;

  useEffect(() => { alive.current = true; return () => { alive.current = false; cancelSpeech(); }; }, []);
  // Esc só fecha antes de haver algo a perder.
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !working && !rows) onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, working, rows]);

  const set = (change: Partial<Saved>) => {
    const next = { ...saved, ...change };
    setSaved(next);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    if (change.size && rows) setRows(buildSpeechCaptions(wordsOfCaptions(rows), lettersOf(change.size)));
  };

  async function start() {
    if (!source) return;
    setError(null);
    setProgress(0);
    try {
      const heard = await transcribe(speechRanges(source.clips), media, saved.language || null, (share) => { if (alive.current) setProgress(share); });
      if (!heard || !alive.current) return;
      const words = wordsOnTimeline(source.clips, heard.words);
      if (!words.length) { setError("Nenhuma fala foi encontrada neste som."); return; }
      setDoubts(words.filter((word) => (word.sure ?? 1) < UNSURE));
      setRows(buildSpeechCaptions(words, lettersOf(saved.size)));
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (alive.current) setProgress(null); }
  }

  const unsureOf = useMemo(() => new Map((rows ?? []).map((row) => [row.id,
    doubts.filter((word) => word.start >= row.start - 0.02 && word.start < row.end - 0.02 && row.text.split(/\s+/).includes(word.text)).map((word) => word.text)])), [rows, doubts]);
  const unsureCount = [...unsureOf.values()].filter((words) => words.length).length;

  const editRow = (id: string, text: string) => setRows((current) => current!.map((row) => row.id === id ? retimeCaption(row, { ...row, text }) : row));
  const removeRow = (id: string) => { if (playingId === id) setPlayingId(null); setRows((current) => current!.filter((row) => row.id !== id)); };
  const hits = rows && find.trim() ? rows.filter((row) => row.text.toLocaleLowerCase("pt-BR").includes(find.trim().toLocaleLowerCase("pt-BR"))).length : 0;
  function replaceAll() {
    const pattern = new RegExp(find.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    setRows((current) => current!.map((row) => { const text = row.text.replace(pattern, () => swap.trim()).replace(/\s+/g, " ").trim(); return text === row.text ? row : retimeCaption(row, { ...row, text }); }));
  }

  // ---- Ouvir uma legenda, seguindo os cortes da timeline -----------------------------
  useEffect(() => {
    const audio = audioRef.current, row = rows?.find((entry) => entry.id === playingId);
    if (!audio || !row || !source) return;
    let frame = 0, clip: TimelineClip | undefined, over = false;
    const enter = (time: number) => {
      clip = source.clips.find((entry) => time < entry.start + entry.duration - 0.01 && entry.start < row.end);
      if (!clip) { setPlayingId(null); return; }
      const at = clip.inPoint + Math.max(0, time - clip.start) * clipSpeed(clip), url = media.find((item) => item.id === clip!.mediaId)!.url;
      if (audio.getAttribute("src") !== url) audio.src = url;
      audio.currentTime = at;
      audio.playbackRate = clipSpeed(clip);
      audio.play().catch(() => { if (!over) { setPlayingId(null); setError("Não foi possível tocar este som."); } });
    };
    const tick = () => {
      if (clip && !audio.seeking) {
        const time = clip.start + (audio.currentTime - clip.inPoint) / clipSpeed(clip);
        if (time >= row.end || audio.ended) { setPlayingId(null); return; }
        if (time >= clip.start + clip.duration - 0.01) enter(clip.start + clip.duration);
      }
      frame = requestAnimationFrame(tick);
    };
    enter(row.start);
    frame = requestAnimationFrame(tick);
    return () => { over = true; cancelAnimationFrame(frame); audio.pause(); };
  }, [playingId]); // eslint-disable-line react-hooks/exhaustive-deps

  const usable = (rows ?? []).filter((row) => row.text.trim());
  const swapCount = source ? replaced(source.clips) : 0;
  const seconds = source ? speechRanges(source.clips).reduce((sum, range) => sum + range.end - range.start, 0) : 0;

  return <div className="modal-backdrop">
    <div className="modal speech-modal" role="dialog" aria-label="Legendas automáticas">
      <div className="modal-head"><div><span className="eyebrow">LEGENDAS</span><h2>{rows ? "Revisar as legendas" : "Legendas automáticas"}</h2></div>
        <button className="icon-button small" title="Fechar" disabled={working} onClick={onClose}><X size={15} /></button></div>

      {rows ? <div className="speech-body">
        <div className="speech-tools">
          <span>Tamanho</span>
          <div className="segmented small" role="radiogroup" aria-label="Tamanho das legendas">
            {CAPTION_SIZES.map((entry) => <button key={entry.id} role="radio" aria-checked={saved.size === entry.id} className={saved.size === entry.id ? "active" : ""} onClick={() => set({ size: entry.id })}>{entry.label}</button>)}
          </div>
          <form className="speech-swap" onSubmit={(event) => { event.preventDefault(); if (hits) replaceAll(); }}>
            <input value={find} placeholder="Trocar…" aria-label="Texto a trocar" onChange={(event) => setFind(event.target.value)} />
            <input value={swap} placeholder="por…" aria-label="Texto novo" onChange={(event) => setSwap(event.target.value)} />
            <button className="button secondary compact" disabled={!hits} title="Útil para nomes que a IA escreveu errado"><Replace size={12} /> Em todas{hits ? ` (${hits})` : ""}</button>
          </form>
        </div>
        {unsureCount > 0 && <p className="speech-note"><AlertTriangle size={13} /> {unsureCount === 1 ? "1 legenda tem" : `${unsureCount} legendas têm`} palavras que a IA não ouviu bem (marcadas em amarelo). Ouça e corrija se precisar.</p>}
        <div className="speech-list" ref={listRef}>
          {rows.map((row, index) => { const unsure = unsureOf.get(row.id) ?? []; return <div key={row.id} className={`speech-row ${unsure.length ? "unsure" : ""} ${playingId === row.id ? "playing" : ""}`}>
            <button className="icon-button small" title="Ouvir esta legenda" aria-label={`Ouvir a legenda ${index + 1}`} onClick={() => setPlayingId(playingId === row.id ? null : row.id)}>{playingId === row.id ? <Pause size={12} /> : <Play size={12} />}</button>
            <span className="mono">{formatTimecode(row.start)}</span>
            <input value={row.text} aria-label={`Legenda ${index + 1}`} title={unsure.length ? `Conferir: ${unsure.join(", ")}` : undefined} spellCheck lang={saved.language || undefined}
              onChange={(event) => editRow(row.id, event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") listRef.current?.querySelectorAll<HTMLInputElement>(".speech-row input")[index + (event.shiftKey ? -1 : 1)]?.focus(); }} />
            <button className="icon-button small" title="Tirar esta legenda" aria-label={`Tirar a legenda ${index + 1}`} onClick={() => removeRow(row.id)}><Trash2 size={12} /></button>
          </div>; })}
        </div>
      </div>
        : working ? <div className="speech-body">
          <p className="speech-message"><Loader2 size={15} className="spin" /> {progress > 0 ? `Ouvindo e escrevendo… ${Math.round(progress * 100)}%` : "Preparando a IA…"}</p>
          <div className="export-bar"><div style={{ width: `${progress * 100}%` }} /></div>
          <p className="speech-hint">Tudo acontece neste computador, na placa de vídeo. O som não é enviado para lugar nenhum.</p>
        </div>
        : <div className="speech-body">
          {!source ? <p className="speech-message">Coloque na timeline um clipe com som para transcrever.</p> : <>
            <label className="speech-field"><span>O que transcrever</span>
              <select value={source.id} onChange={(event) => setSourceId(event.target.value)}>{sources.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
            <label className="speech-field"><span>Idioma da fala</span>
              <select value={saved.language} onChange={(event) => set({ language: event.target.value })}>{LANGUAGES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
            <label className="speech-field"><span>Tamanho das legendas</span>
              <select value={saved.size} onChange={(event) => set({ size: event.target.value })}>{CAPTION_SIZES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} (até {entry.letters} letras)</option>)}</select></label>
          </>}
          {!inTauri() ? <p className="speech-note"><AlertTriangle size={13} /> A transcrição só funciona no aplicativo.</p>
            : model.download !== null ? <div className="speech-model">
              <span>Baixando o modelo de IA… {megabytes(model.download)} de {megabytes(MODEL_BYTES)}</span>
              <div className="export-bar"><div style={{ width: `${model.download / MODEL_BYTES * 100}%` }} /></div>
              <button className="button secondary compact" onClick={cancelDownload}>Cancelar</button>
            </div>
            : model.ready === false ? <div className="speech-model">
              <span>A transcrição usa um modelo de IA (Whisper, da OpenAI) que não vem no instalador. Ele é baixado uma única vez do site Hugging Face; depois funciona sem internet.</span>
              <button className="button primary" onClick={() => void downloadModel()}><Download size={14} /> Baixar o modelo ({megabytes(MODEL_BYTES)})</button>
            </div>
            : model.ready ? <p className="speech-hint">Modelo de IA pronto neste computador. <button className="link-button" title="Dá para baixar de novo depois" onClick={() => void removeModel()}>Apagar e liberar {megabytes(MODEL_BYTES)}</button></p> : null}
          {(error || model.error) && <p className="speech-note"><AlertTriangle size={13} /> {error || model.error}</p>}
        </div>}

      <div className="modal-foot">
        <span>{rows ? <><b>{usable.length} legenda(s)</b>{swapCount ? ` · ${swapCount === 1 ? "a legenda que já existe" : `as ${swapCount} que já existem`} neste trecho ${swapCount === 1 ? "será trocada" : "serão trocadas"}` : ""}</>
          : source && !working ? `${formatTimecode(Math.round(seconds))} de som para ouvir` : ""}</span>
        <div>
          {rows ? <button className="button secondary" onClick={() => { setPlayingId(null); setRows(null); setError(null); }}>Descartar</button>
            : <button className="button secondary" onClick={working ? cancelSpeech : onClose}>Cancelar</button>}
          {rows ? <button className="button primary" disabled={!usable.length} onClick={() => onApply(usable.map((row) => ({ ...row, text: row.text.trim() })), source!.clips)}><Captions size={14} /> Usar estas legendas</button>
            : <button className="button primary" disabled={!source || !model.ready || working} onClick={() => void start()}><Captions size={14} /> Transcrever</button>}
        </div>
      </div>
      <audio ref={audioRef} preload="auto" />
    </div>
  </div>;
}
