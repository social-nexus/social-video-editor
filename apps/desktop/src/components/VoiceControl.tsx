import { Loader2, RotateCcw, Sparkles } from "lucide-react";
import { DEFAULT_VOICE, VOICE_LEVELS, voiceKey } from "../lib/voice";
import { retryVoice, useVoices, voiceAvailable } from "../lib/voiceStore";
import type { MediaItem, TimelineClip, VoiceLevel } from "../types";

type Props = { clips: TimelineClip[]; media: Map<string, MediaItem>; onChange: (level: VoiceLevel | null) => void };

/** Melhorar voz: um clique liga nos clipes selecionados; ligado, dá para trocar a força e ver o andamento. */
export default function VoiceControl({ clips, media, onChange }: Props) {
  const { files, failed, job } = useVoices();
  const level = clips.find((clip) => clip.voice)?.voice;
  const on = clips.every((clip) => clip.voice);
  const keys = clips.flatMap((clip) => { const path = media.get(clip.mediaId)?.path; return clip.voice && path ? [{ path, level: clip.voice, key: voiceKey(path, clip.voice) }] : []; });
  const error = keys.find(({ key }) => failed.has(key));
  const waiting = keys.some(({ key }) => !files.has(key) && !failed.has(key));
  const current = job && keys.some(({ key }) => key === job.key) ? Math.round(job.done * 100) : null;
  return <span className="voice-control">
    <button className={`button secondary compact ${on ? "active" : ""}`} disabled={!voiceAvailable()} aria-pressed={on}
      title={voiceAvailable() ? "Tira o ruído de fundo, deixa a voz mais clara e o volume parelho. O arquivo original não muda." : "Melhorar voz só funciona no aplicativo."}
      onClick={() => onChange(on ? null : level ?? DEFAULT_VOICE)}>
      {waiting ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />} {on ? "Voz melhorada" : "Melhorar voz"}</button>
    {level && <select value={level} aria-label="Força da melhoria de voz" title="Quanto limpar e equilibrar a voz" onChange={(event) => onChange(event.target.value as VoiceLevel)}>
      {VOICE_LEVELS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>}
    {waiting && <em>{current === null ? "na fila…" : `${current}%`}</em>}
    {error && <button className="button secondary compact" title={failed.get(error.key)} onClick={() => retryVoice(error.path, error.level)}><RotateCcw size={12} /> Falhou: tentar de novo</button>}
  </span>;
}
