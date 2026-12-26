import type { MediaItem, TimelineState, VoiceLevel } from "../types";
import { clipVolume, trackAudible } from "./audio";

/** Melhorar voz: as contas que não dependem do app (testáveis). O som é feito pelo voice.rs. */

export const VOICE_LEVELS: { id: VoiceLevel; label: string }[] = [
  { id: "light", label: "Suave" }, { id: "medium", label: "Média" }, { id: "strong", label: "Forte" },
];
export const DEFAULT_VOICE: VoiceLevel = "medium";
export const validVoice = (value: unknown): VoiceLevel | null => VOICE_LEVELS.find((level) => level.id === value)?.id ?? null;

export type VoiceKey = { path: string; level: VoiceLevel };
export const voiceKey = (path: string, level: VoiceLevel) => `${level}|${path}`;

/** Cópias de som que os clipes que se ouvem precisam, sem repetir (os pedaços da mesma mídia usam a mesma). */
export function wantedVoices(state: Pick<TimelineState, "clips" | "tracks">, media: MediaItem[]): VoiceKey[] {
  const wanted = new Map<string, VoiceKey>();
  const tracks = new Map(state.tracks.map((track) => [track.id, track]));
  for (const clip of state.clips) {
    const track = tracks.get(clip.trackId);
    if (!clip.voice || clip.text || clipVolume(clip) === 0 || !track || !trackAudible(track, state.tracks)) continue;
    const item = media.find((entry) => entry.id === clip.mediaId);
    if (item?.path && !item.missing && item.kind !== "image") wanted.set(voiceKey(item.path, clip.voice), { path: item.path, level: clip.voice });
  }
  return [...wanted.values()];
}
