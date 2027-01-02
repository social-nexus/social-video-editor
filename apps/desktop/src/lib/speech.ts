import type { Caption, MediaItem, TimelineClip, TimelineState, Track } from "../types";
import { clipVolume, trackAudible } from "./audio";
import { captionWords } from "./captionWords";
import type { SpeechWord } from "./speechCore";
import { roundTime } from "./time";
import { clipSpeed } from "./timeline";

/** Da timeline para o som a transcrever, e das palavras ouvidas para as legendas. */

export type SpeechSource = { id: string; label: string; clips: TimelineClip[] };
const hasSound = (item: MediaItem | undefined) => Boolean(item && !item.missing && item.kind !== "image" && !/\.gif$/i.test(item.path ?? item.name));

/** De onde dá para transcrever: o clipe selecionado e cada trilha com som. A primeira é a sugestão. */
export function speechSources(state: TimelineState, media: MediaItem[], selectedId: string | null, nameOf: (track: Track) => string): SpeechSource[] {
  const items = new Map(media.map((item) => [item.id, item]));
  const usable = (clip: TimelineClip) => !clip.text && hasSound(items.get(clip.mediaId)) && clipVolume(clip) > 0;
  const tracks = state.tracks.map((track) => ({ track, clips: state.clips.filter((clip) => clip.trackId === track.id && usable(clip)).sort((a, b) => a.start - b.start) }))
    .filter((entry) => entry.clips.length)
    // Narração costuma estar numa trilha de áudio (a de voz, se foi marcada); trilhas sem som vão para o fim.
    .sort((a, b) => rank(a.track) - rank(b.track));
  function rank(track: Track) { return (trackAudible(track, state.tracks) ? 0 : 4) + (track.ducking ? 0 : track.kind === "audio" ? 1 : 2); }
  const selected = state.clips.find((clip) => clip.id === selectedId && usable(clip));
  return [
    ...(selected ? [{ id: "clip", label: `Só o clipe selecionado (${items.get(selected.mediaId)!.name})`, clips: [selected] }] : []),
    ...tracks.map(({ track, clips }) => ({ id: track.id, label: `Trilha ${nameOf(track)} · ${clips.length === 1 ? items.get(clips[0].mediaId)!.name : `${clips.length} clipes`}`, clips })),
  ];
}

export type SpeechRange = { mediaId: string; start: number; end: number };
/** Pedaços da mesma mídia separados por menos que isso são ouvidos de uma vez: o modelo entende melhor a frase inteira. */
const JOIN_GAP = 5;

/** Trechos das mídias que precisam ser ouvidos (cada trecho uma vez só). */
export function speechRanges(clips: TimelineClip[]): SpeechRange[] {
  const ranges: SpeechRange[] = [];
  const all = clips.map((clip) => ({ mediaId: clip.mediaId, start: clip.inPoint, end: clip.inPoint + clip.duration * clipSpeed(clip) }))
    .sort((a, b) => a.mediaId < b.mediaId ? -1 : a.mediaId > b.mediaId ? 1 : a.start - b.start);
  for (const range of all) {
    const last = ranges[ranges.length - 1];
    if (last && last.mediaId === range.mediaId && range.start <= last.end + JOIN_GAP) last.end = Math.max(last.end, range.end);
    else ranges.push({ ...range });
  }
  return ranges;
}

/** Palavras de cada mídia (no tempo do arquivo) → palavras na timeline. O que foi cortado do vídeo não vira legenda. */
export function wordsOnTimeline(clips: TimelineClip[], heard: Map<string, SpeechWord[]>): SpeechWord[] {
  return clips.flatMap((clip) => {
    const speed = clipSpeed(clip), to = clip.inPoint + clip.duration * speed;
    const place = (time: number) => clip.start + (Math.min(to, Math.max(clip.inPoint, time)) - clip.inPoint) / speed;
    return (heard.get(clip.mediaId) ?? []).filter((word) => { const middle = (word.start + word.end) / 2; return middle >= clip.inPoint && middle < to; })
      .map((word) => ({ ...word, start: place(word.start), end: place(word.end) }));
  }).sort((a, b) => a.start - b.start);
}

/** Letras por legenda. */
export const CAPTION_SIZES = [{ id: "short", label: "Curtas", letters: 24 }, { id: "medium", label: "Médias", letters: 40 }, { id: "long", label: "Longas", letters: 64 }] as const;
const PAUSE = 0.6, LONGEST = 6;

/** Palavras que puxam a próxima: a legenda não deve terminar nelas. */
const HANGING = /^(e|ou|mas|que|se|o|a|os|as|um|uma|de|do|da|dos|das|no|na|nos|nas|em|com|por|para|pra|ao|à|and|or|but|that|the|an|of|to|in|on|at|for|with|y|el|la|los|las|un|una|del|en|con)$/i;

/** Divide uma frase em pedaços parecidos, de preferência depois de vírgula, sem deixar palavra sozinha no fim. */
function splitPhrase(words: SpeechWord[], letters: number): SpeechWord[][] {
  const best = [0], cut = [0];
  for (let end = 1; end <= words.length; end++) {
    best[end] = Infinity;
    let length = -1;
    for (let start = end - 1; start >= 0; start--) {
      length += words[start].text.length + 1;
      const single = start === end - 1;
      if (!single && (length > letters || words[end - 1].end - words[start].start > LONGEST)) break;
      const natural = end === words.length || /[,;:…]["'”»)]*$/.test(words[end - 1].text);
      const cost = best[start] + (Math.max(0, letters - length) / letters) ** 2 + (natural ? 0 : HANGING.test(words[end - 1].text) ? 0.4 : 0.12) + (single && words.length > 1 ? 0.5 : 0);
      if (cost < best[end]) { best[end] = cost; cut[end] = start; }
    }
  }
  const parts: SpeechWord[][] = [];
  for (let end = words.length; end > 0; end = cut[end]) parts.unshift(words.slice(cut[end], end));
  return parts;
}

/** Palavras com tempo → legendas prontas para revisar. */
export function buildSpeechCaptions(words: SpeechWord[], letters: number, newId: () => string = () => crypto.randomUUID()): Caption[] {
  const phrases: SpeechWord[][] = [];
  words.forEach((word, index) => {
    const before = words[index - 1];
    if (!before || /[.!?…]["'”»)]*$/.test(before.text) || word.start - before.end > PAUSE) phrases.push([]);
    phrases[phrases.length - 1].push(word);
  });
  const parts = phrases.flatMap((phrase) => splitPhrase(phrase, letters));
  return parts.flatMap((part, index): Caption[] => {
    const start = roundTime(part[0].start), next = parts[index + 1]?.[0].start ?? Infinity;
    // Fica mais um instante na tela para dar tempo de ler, sem invadir a próxima.
    const spoken = part[part.length - 1].end;
    const end = roundTime(Math.min(next, Math.max(spoken + (next - spoken < 0.4 ? 0.4 : 0.2), start + 0.5)));
    if (end - start < 0.05) return [];
    return [{ id: newId(), start, end, text: part.map((word) => word.text).join(" "), words: part.map((word) => Math.max(0, roundTime(word.start - start))) }];
  });
}

/** Abaixo disso o modelo costuma ter errado: a legenda aparece marcada para conferir. */
const UNSURE = 0.5;
/** Palavras que a IA não ouviu bem, por legenda (só as que continuam escritas nela). */
export function unsureWords(captions: Caption[], words: SpeechWord[]): Map<string, string[]> {
  const doubts = words.filter((word) => (word.sure ?? 1) < UNSURE);
  return new Map(captions.map((row) => [row.id,
    doubts.filter((word) => word.start >= row.start - 0.02 && word.start < row.end - 0.02 && row.text.split(/\s+/).includes(word.text)).map((word) => word.text)]));
}

/** Legendas já revisadas → palavras, para dividir de novo em outro tamanho sem perder as correções. */
export const wordsOfCaptions = (captions: Caption[]): SpeechWord[] =>
  captions.flatMap((caption) => captionWords(caption).map(({ text, start, end }) => ({ text, start, end })));

/** Põe as legendas novas no projeto: as antigas do mesmo trecho saem, o resto fica. */
export function placeCaptions(existing: Caption[], fresh: Caption[], clips: TimelineClip[]): Caption[] {
  const covered = (caption: Caption) => clips.some((clip) => caption.start < clip.start + clip.duration - 0.05 && caption.end > clip.start + 0.05);
  return [...existing.filter((caption) => !covered(caption)), ...fresh].sort((a, b) => a.start - b.start || a.end - b.end);
}
