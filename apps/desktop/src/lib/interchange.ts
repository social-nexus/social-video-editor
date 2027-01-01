import { hasKeys, linearTimes, opacityAt, PLACEMENT_CHANNELS, placementAt, volumeKeysAt } from "./keyframes";
import { clipFrameAt } from "./effects";
import type { KeyChannel, MediaItem, TimelineClip, TimelineState, Track } from "../types";
import { clipVolume, effectiveFades, trackAudible, trackVolume } from "./audio";
import { effectiveAnimations } from "./animations";
import { effectiveTransition } from "./transitions";
import { placementOf } from "./placement";
import { FULL_CROP, isFullCrop } from "./crop";
import { isNeutralColor } from "./color";
import { clipEnd, clipSpeed } from "./timeline";

/**
 * Leva a montagem para outros editores:
 * - XML do Final Cut Pro 7 (xmeml 5), que o Premiere e o DaVinci Resolve importam: todas as trilhas.
 * - EDL (CMX 3600): só os cortes de uma trilha de vídeo, para programas mais antigos.
 * As mídias são citadas pelo caminho no disco, nunca copiadas nem alteradas.
 */
export type MediaDetails = {
  width: number | null; height: number | null;
  /** Quadros por segundo do arquivo (29,97 = 29.97). */
  fps: number | null;
  duration: number | null;
  hasVideo: boolean; hasAudio: boolean;
  channels: number; sampleRate: number;
  /** Timecode gravado no arquivo ("01:00:00:00"), se houver. */
  timecode: string | null;
};
export type InterchangeInput = {
  state: TimelineState; media: MediaItem[]; details: Map<string, MediaDetails>;
  width: number; height: number; fps: number; name: string;
};
export type InterchangeResult = { text: string; warnings: string[]; clips: number };

const escapeXml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (value: number, digits = 5) => String(Number(value.toFixed(digits)) || 0);

/** Endereço do arquivo como o Premiere escreve: file://localhost/D%3a/pasta/v%C3%ADdeo.mp4 */
export function pathUrl(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").map((part) => encodeURIComponent(part).replace(/%3A/g, "%3a").replace(/'/g, "%27"));
  const joined = parts.join("/");
  if (joined.startsWith("//")) return `file:${joined}`; // pasta de rede (\\\\servidor\\pasta)
  return `file://localhost${joined.startsWith("/") ? "" : "/"}${joined}`;
}

/** 29,97 → 30 com NTSC; 25 → 25. */
export function xmlRate(fps: number): { timebase: number; ntsc: boolean } {
  const timebase = Math.max(1, Math.round(fps));
  return { timebase, ntsc: Math.abs(timebase / 1.001 - fps) < 0.005 };
}

/** Quadros → timecode sem "drop frame". */
export function framesToTimecode(frames: number, timebase: number): string {
  const f = Math.max(0, Math.round(frames));
  const two = (value: number) => String(value).padStart(2, "0");
  const seconds = Math.floor(f / timebase);
  return `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}:${two(f % timebase)}`;
}
export function timecodeToFrames(timecode: string | null, timebase: number): number {
  const parts = /^(\d+)[:;.](\d+)[:;.](\d+)[:;.](\d+)$/.exec(timecode ?? "");
  if (!parts) return 0;
  const [h, m, s, f] = parts.slice(1).map(Number);
  return (h * 3600 + m * 60 + s) * timebase + f;
}

const isStill = (item: MediaItem) => item.kind === "image" && !/\.gif$/i.test(item.path ?? item.name);

/** Clipes que podem ir, com a mídia, e a contagem do que fica para trás. */
function usableClips({ state, media }: InterchangeInput) {
  const byId = new Map(media.map((item) => [item.id, item]));
  let missing = 0, texts = 0;
  const usable = new Map<string, MediaItem>();
  for (const clip of state.clips) {
    if (clip.text) { texts++; continue; }
    const item = byId.get(clip.mediaId);
    if (!item?.path || item.missing) missing++; else usable.set(clip.id, item);
  }
  return { usable, missing, texts };
}

const count = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;
function commonWarnings(missing: number, texts: number, captions: number) {
  const list: string[] = [];
  if (missing) list.push(`${count(missing, "clipe ficou", "clipes ficaram")} de fora: mídia não encontrada.`);
  if (texts) list.push(`${count(texts, "texto ficou", "textos ficaram")} de fora: refaça no outro editor.`);
  if (captions) list.push("As legendas não vão neste arquivo: exporte em SRT na aba Legendas.");
  return list;
}

type Fades = { frame: number; value: number }[];
const parameter = (id: string, name: string, min: number, max: number, value: string, keys?: { when: number; value: string }[]) =>
  `<parameter><parameterid>${id}</parameterid><name>${name}</name>${min === max ? "" : `<valuemin>${min}</valuemin><valuemax>${max}</valuemax>`}<value>${value}</value>${
    (keys ?? []).map((key) => `<keyframe><when>${key.when}</when><value>${key.value}</value></keyframe>`).join("")}</parameter>`;
const effect = (name: string, id: string, category: string, type: string, mediatype: string, parameters: string) =>
  `<filter><effect><name>${name}</name><effectid>${id}</effectid><effectcategory>${category}</effectcategory><effecttype>${type}</effecttype><mediatype>${mediatype}</mediatype>${parameters}</effect></filter>`;

/** Subida e descida (0–1) em quadros do clipe; null = sem fade. */
function ramp(inFrames: number, outFrames: number, length: number): Fades | null {
  if (inFrames <= 0 && outFrames <= 0) return null;
  const keys: Fades = [];
  if (inFrames > 0) keys.push({ frame: 0, value: 0 }, { frame: inFrames, value: 1 });
  if (outFrames > 0) keys.push({ frame: Math.max(inFrames, length - outFrames), value: 1 }, { frame: length, value: 0 });
  return keys.filter((key, i) => !i || key.frame > keys[i - 1].frame);
}

/**
 * Posição, tamanho e rotação do "Basic Motion": escala em % do tamanho original da mídia; centro medido a partir
 * do meio do quadro, em frações do tamanho original da mídia (é assim que o formato guarda).
 */
export function basicMotion(clip: TimelineClip, size: { width: number; height: number }, frame: { width: number; height: number }) {
  const crop = clip.crop ?? FULL_CROP, p = placementOf(clip);
  const fits = [frame.width / (size.width * crop.w), frame.height / (size.height * crop.h)];
  const fit = clip.fit === "cover" ? Math.max(...fits) : Math.min(...fits);
  const angle = p.rotation * Math.PI / 180;
  const pose = (m: { scale: number; x: number; y: number }) => {
    // Dentro da camada: movimento de câmera e o corte (o pedaço cortado fica no centro).
    const dx = p.scale * m.scale * (m.x * frame.width - (crop.x + crop.w / 2 - 0.5) * size.width * fit);
    const dy = p.scale * m.scale * (m.y * frame.height - (crop.y + crop.h / 2 - 0.5) * size.height * fit);
    const x = p.x * frame.width + dx * Math.cos(angle) - dy * Math.sin(angle);
    const y = p.y * frame.height + dx * Math.sin(angle) + dy * Math.cos(angle);
    return { scale: fit * p.scale * m.scale * 100, horiz: x / size.width, vert: y / size.height };
  };
  const still = { scale: 1, x: 0, y: 0 };
  return { rotation: p.rotation, pose, from: pose(clip.motion?.from ?? still), to: clip.motion ? pose(clip.motion.to) : null };
}

export function buildFcpXml(input: InterchangeInput): InterchangeResult {
  const { state, details, width, height, fps, name } = input;
  const { usable, missing, texts } = usableClips(input);
  const F = (seconds: number) => Math.round(seconds * fps);
  const rateXml = (rate: { timebase: number; ntsc: boolean }) => `<rate><timebase>${rate.timebase}</timebase><ntsc>${rate.ntsc ? "TRUE" : "FALSE"}</ntsc></rate>`;
  const sequenceRate = rateXml({ timebase: fps, ntsc: false });
  const total = Math.max(0, ...state.clips.filter((clip) => usable.has(clip.id)).map((clip) => F(clipEnd(clip))));
  const detailsOf = (item: MediaItem) => details.get(item.path!);
  const hasAudio = (item: MediaItem) => item.kind !== "image" && (detailsOf(item)?.hasAudio ?? true);
  const hasPicture = (item: MediaItem) => item.kind !== "audio" && (detailsOf(item)?.hasVideo ?? true);
  let simplified = 0, noHandle = 0, otherTransitions = 0, noSize = 0;

  // Arquivo: descrito inteiro na primeira vez; depois, só a referência.
  const fileIds = new Map<string, string>();
  const fileXml = (item: MediaItem) => {
    const known = fileIds.get(item.id);
    if (known) return `<file id="${known}"/>`;
    const id = `file-${fileIds.size + 1}`;
    fileIds.set(item.id, id);
    const d = detailsOf(item);
    const rate = xmlRate(!isStill(item) && d?.fps ? d.fps : fps);
    const real = rate.ntsc ? rate.timebase / 1.001 : rate.timebase;
    // Foto: não tem fim; uma hora dá folga para qualquer clipe.
    const frames = isStill(item) ? fps * 3600 : Math.max(1, Math.round((d?.duration ?? item.duration ?? total / fps) * real));
    const video = hasPicture(item) ? `<video><samplecharacteristics>${rateXml(rate)}${d?.width && d.height ? `<width>${d.width}</width><height>${d.height}</height>` : ""}<anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></video>` : "";
    const audio = hasAudio(item) ? `<audio><samplecharacteristics><depth>16</depth><samplerate>${d?.sampleRate || 48000}</samplerate></samplecharacteristics><channelcount>${d?.channels || 2}</channelcount></audio>` : "";
    const start = timecodeToFrames(d?.timecode ?? null, rate.timebase);
    return `<file id="${id}"><name>${escapeXml(item.name)}</name><pathurl>${escapeXml(pathUrl(item.path!))}</pathurl>${rateXml(rate)}<duration>${frames}</duration>`
      + `<timecode>${rateXml(rate)}<string>${framesToTimecode(start, rate.timebase)}</string><frame>${start}</frame><displayformat>NDF</displayformat></timecode><media>${video}${audio}</media></file>`;
  };

  // Transições: começam no corte; o clipe anterior continua por baixo (precisa ter sobra depois do corte).
  const incoming = new Map<string, number>(), outgoing = new Map<string, number>();
  for (const clip of state.clips) {
    const effective = effectiveTransition(clip, state.clips);
    if (!effective || !usable.has(clip.id) || !usable.has(effective.from.id)) continue;
    const { from, transition } = effective, item = usable.get(from.id)!;
    let frames = Math.max(1, F(clip.start + transition.duration) - F(clip.start));
    const length = detailsOf(item)?.duration ?? item.duration;
    if (item.kind === "video" && length) frames = Math.min(frames, Math.floor(((length - from.inPoint) / clipSpeed(from) - from.duration) * fps + 1e-6));
    if (frames < 1) { noHandle++; continue; }
    if (transition.type !== "dissolve") otherTransitions++;
    incoming.set(clip.id, frames);
    outgoing.set(from.id, frames);
  }

  /** Instantes dos keyframes de um clipe, em quadros a partir do começo dele. `every` = também um ponto a cada tantos segundos. */
  const atFrames = (clip: TimelineClip, channels: KeyChannel[], every = Infinity) => {
    const times = linearTimes(clip, channels, 1 / fps);
    if (Number.isFinite(every)) for (let at = every; at < clip.duration; at += every) times.push(at);
    const frames = new Map(times.sort((a, b) => a - b).map((time) => [F(time), time]));
    return [...frames].map(([frame]) => ({ frame, time: Math.min(clip.duration, frame / fps) }));
  };
  /** Fade × keyframes (opacidade ou volume). Sem keyframes, só o fade. */
  const blendRamp = (clip: TimelineClip, channel: "opacity" | "volume", fades: Fades | null, length: number): Fades | null => {
    const fixed = channel === "opacity" ? clip.opacity ?? 1 : 1;
    if (!hasKeys(clip, [channel])) return fades?.map((key) => ({ ...key, value: key.value * fixed })) ?? null;
    const frames = [...new Set([...atFrames(clip, [channel], fades ? 0.1 : Infinity).map((entry) => entry.frame), ...(fades ?? []).map((key) => key.frame)])].filter((frame) => frame <= length).sort((a, b) => a - b);
    const fadeAt = (frame: number) => {
      if (!fades?.length) return 1;
      const next = fades.findIndex((key) => key.frame > frame);
      if (next === 0) return fades[0].value;
      if (next < 0) return fades[fades.length - 1].value;
      const a = fades[next - 1], b = fades[next];
      return a.value + (b.value - a.value) * (frame - a.frame) / (b.frame - a.frame);
    };
    return frames.map((frame) => ({ frame, value: fadeAt(frame) * (channel === "opacity" ? opacityAt(clip, frame / fps) : volumeKeysAt(clip, frame / fps)) }));
  };

  /** Tempos de um clipe, em quadros da sequência (com velocidade, "in" e "out" já contam na velocidade nova). */
  const times = (clip: TimelineClip, item: MediaItem) => {
    const start = F(clip.start), end = Math.max(start + 1, F(clipEnd(clip)));
    const speed = clipSpeed(clip), sourceIn = isStill(item) ? 0 : Math.round(clip.inPoint / speed * fps);
    const length = detailsOf(item)?.duration ?? item.duration;
    const duration = isStill(item) ? fps * 3600 : Math.max(sourceIn + end - start, Math.round((length ?? 0) / speed * fps));
    return { start, end, length: end - start, sourceIn, duration, speed };
  };
  const speedFilter = (speed: number, mediatype: string) => Math.abs(speed - 1) < 1e-6 ? "" : effect("Time Remap", "timeremap", "motion", "motion", mediatype,
    `<parameter><parameterid>variablespeed</parameterid><name>variablespeed</name><valuemin>0</valuemin><valuemax>1</valuemax><value>0</value></parameter>`
    + parameter("speed", "speed", -100000, 100000, n(speed * 100, 3))
    + `<parameter><parameterid>reverse</parameterid><name>reverse</name><value>FALSE</value></parameter><parameter><parameterid>frameblending</parameterid><name>frameblending</name><value>FALSE</value></parameter>`);

  const videoTracks = state.tracks.filter((track) => track.kind === "video");
  const placedVideo = new Map<string, { track: number; index: number }>();
  const videoClips = videoTracks.map((track, trackIndex) => {
    const clips = state.clips.filter((clip) => clip.trackId === track.id && usable.has(clip.id) && hasPicture(usable.get(clip.id)!)).sort((a, b) => a.start - b.start);
    clips.forEach((clip, index) => placedVideo.set(clip.id, { track: trackIndex + 1, index: index + 1 }));
    return { track, clips };
  });

  // Som: cada trilha do projeto vira uma trilha mono ou um par (esquerda/direita) no XML.
  type AudioTrack = { track: Track; clips: TimelineClip[]; channel: number; channels: number };
  const audioTracks: AudioTrack[] = [];
  for (const track of state.tracks) {
    const clips = state.clips.filter((clip) => clip.trackId === track.id && usable.has(clip.id) && hasAudio(usable.get(clip.id)!)).sort((a, b) => a.start - b.start);
    if (!clips.length) continue;
    const channels = clips.some((clip) => (detailsOf(usable.get(clip.id)!)?.channels ?? 2) > 1) ? 2 : 1;
    for (let channel = 1; channel <= channels; channel++) audioTracks.push({ track, clips, channel, channels });
  }
  const linksOf = (clip: TimelineClip) => {
    const links: string[] = [];
    const video = placedVideo.get(clip.id);
    if (video) links.push(`<link><linkclipref>v-${clip.id}</linkclipref><mediatype>video</mediatype><trackindex>${video.track}</trackindex><clipindex>${video.index}</clipindex></link>`);
    audioTracks.forEach((entry, i) => {
      const index = entry.clips.indexOf(clip);
      if (index >= 0) links.push(`<link><linkclipref>a${entry.channel}-${clip.id}</linkclipref><mediatype>audio</mediatype><trackindex>${i + 1}</trackindex><clipindex>${index + 1}</clipindex><groupindex>1</groupindex></link>`);
    });
    return links.length > 1 ? links.join("") : "";
  };

  const videoXml = videoClips.map(({ track, clips }) => {
    const items = clips.map((clip) => {
      const item = usable.get(clip.id)!, t = times(clip, item), d = detailsOf(item);
      const before = incoming.get(clip.id), after = outgoing.get(clip.id);
      const filters: string[] = [speedFilter(t.speed, "video")];
      if (d?.width && d.height) {
        const source = { width: d.width, height: d.height };
        const m = basicMotion({ ...clip, placement: placementAt(clip, 0) }, source, { width, height });
        const center = (pose: typeof m.from) => `<horiz>${n(pose.horiz)}</horiz><vert>${n(pose.vert)}</vert>`;
        // Keyframes: as curvas vão em retas, com um ponto em cada mudança de direção (e por quadro, junto com a câmera).
        const moving = hasKeys(clip, PLACEMENT_CHANNELS);
        const turns: { when: number; value: string }[] = [];
        const moves = !moving ? [] : atFrames(clip, PLACEMENT_CHANNELS, clip.motion ? 0.1 : Infinity).map(({ frame, time }) => {
          const placement = placementAt(clip, time), when = t.sourceIn + frame;
          turns.push({ when, value: n(placement.rotation, 2) });
          return { when, pose: basicMotion({ ...clip, placement }, source, { width, height }).pose(clipFrameAt(clip, clip.start + time)) };
        });
        const keys = moving ? moves : m.to ? [{ when: t.sourceIn, pose: m.from }, { when: t.sourceIn + t.length, pose: m.to }] : [];
        filters.push(effect("Basic Motion", "basic", "motion", "motion", "video",
          parameter("scale", "Scale", 0, 1000, n(m.from.scale, 3), keys.map((key) => ({ when: key.when, value: n(key.pose.scale, 3) })))
          + parameter("rotation", "Rotation", -8640, 8640, n(m.rotation, 2), turns)
          + parameter("center", "Center", 0, 0, center(m.from), keys.map((key) => ({ when: key.when, value: center(key.pose) })))));
      } else noSize++;
      if (!isFullCrop(clip.crop)) {
        const c = clip.crop!;
        filters.push(effect("Crop", "crop", "motion", "motion", "video", ([["left", c.x], ["right", 1 - c.x - c.w], ["top", c.y], ["bottom", 1 - c.y - c.h]] as [string, number][])
          .map(([side, value]) => parameter(side, side, 0, 100, n(value * 100, 3))).join("")));
      }
      const { inDur, outDur } = effectiveAnimations(clip);
      const fades = ramp(clip.animIn ? F(inDur) : 0, clip.animOut ? F(outDur) : 0, t.length);
      const opacity = blendRamp(clip, "opacity", fades, t.length);
      if (opacity || clip.opacity !== undefined) filters.push(effect("Opacity", "opacity", "motion", "motion", "video",
        parameter("opacity", "Opacity", 0, 100, n((clip.opacity ?? 1) * 100), opacity?.map((key) => ({ when: t.sourceIn + key.frame, value: n(key.value * 100) })))));
      if ((clip.animIn && clip.animIn.type !== "fade") || (clip.animOut && clip.animOut.type !== "fade") || clip.loop || clip.chroma || clip.matte || clip.lut || clip.blur || clip.backdrop
        || clip.blend || !isNeutralColor(clip.color) || clip.fit?.startsWith("stretch")) simplified++;
      const transition = before ? `<transitionitem>${sequenceRate}<start>${t.start}</start><end>${t.start + before}</end><alignment>start</alignment><effect><name>Cross Dissolve</name><effectid>Cross Dissolve</effectid><effectcategory>Dissolve</effectcategory><effecttype>transition</effecttype><mediatype>video</mediatype><wipecode>0</wipecode><wipeaccuracy>100</wipeaccuracy><startratio>0</startratio><endratio>1</endratio><reverse>FALSE</reverse></effect></transitionitem>` : "";
      return `${transition}<clipitem id="v-${clip.id}"><name>${escapeXml(item.name)}</name><enabled>TRUE</enabled><duration>${t.duration}</duration>${sequenceRate}`
        + `<start>${before ? -1 : t.start}</start><end>${after ? -1 : t.end}</end><in>${t.sourceIn}</in><out>${t.sourceIn + t.length + (after ?? 0)}</out>`
        + `${isStill(item) ? "<stillframe>TRUE</stillframe>" : ""}${fileXml(item)}${filters.join("")}${linksOf(clip)}</clipitem>`;
    });
    return `<track>${items.join("\n")}<enabled>${track.hidden ? "FALSE" : "TRUE"}</enabled><locked>FALSE</locked></track>`;
  });

  const audioXml = audioTracks.map(({ track, clips, channel, channels }) => {
    const items = clips.map((clip) => {
      const item = usable.get(clip.id)!, t = times(clip, item);
      const gain = clipVolume(clip) * trackVolume(track);
      const fade = effectiveFades(clip);
      const keys = blendRamp(clip, "volume", ramp(F(fade.fadeIn), F(fade.fadeOut), t.length), t.length);
      const levels = gain !== 1 || keys ? effect("Audio Levels", "audiolevels", "audiolevels", "audiolevels", "audio",
        parameter("level", "Level", 0, 3.98109, n(gain), keys?.map((key) => ({ when: t.sourceIn + key.frame, value: n(gain * key.value) })))) : "";
      const mono = (detailsOf(item)?.channels ?? 2) < 2;
      return `<clipitem id="a${channel}-${clip.id}"><name>${escapeXml(item.name)}</name><enabled>TRUE</enabled><duration>${t.duration}</duration>${sequenceRate}`
        + `<start>${t.start}</start><end>${t.end}</end><in>${t.sourceIn}</in><out>${t.sourceIn + t.length}</out>${fileXml(item)}`
        + `<sourcetrack><mediatype>audio</mediatype><trackindex>${mono ? 1 : channel}</trackindex></sourcetrack>${speedFilter(t.speed, "audio")}${levels}${linksOf(clip)}</clipitem>`;
    });
    const attributes = channels === 2 ? ` currentExplodedTrackIndex="${channel - 1}" totalExplodedTrackCount="2" premiereTrackType="Stereo"` : ` premiereTrackType="Mono"`;
    return `<track${attributes}>${items.join("\n")}<enabled>${trackAudible(track, state.tracks) ? "TRUE" : "FALSE"}</enabled><locked>FALSE</locked><outputchannelindex>${channel}</outputchannelindex></track>`;
  });

  const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="5">
<sequence id="sequence-1"><name>${escapeXml(name)}</name><duration>${total}</duration>${sequenceRate}
<timecode>${sequenceRate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>
<media>
<video><format><samplecharacteristics>${sequenceRate}<width>${width}</width><height>${height}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></format>
${videoXml.join("\n")}
</video>
<audio><numOutputChannels>2</numOutputChannels><format><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics></format>
<outputs><group><index>1</index><numchannels>1</numchannels><downmix>0</downmix><channel><index>1</index></channel></group><group><index>2</index><numchannels>1</numchannels><downmix>0</downmix><channel><index>2</index></channel></group></outputs>
${audioXml.join("\n")}
</audio>
</media>
</sequence>
</xmeml>
`;
  const warnings = commonWarnings(missing, texts, state.captions.length);
  if (simplified) warnings.push(`${count(simplified, "clipe perde", "clipes perdem")} efeitos que o formato não leva (cor, LUT, fundo removido, desfoque, mesclagem, esticar, animações além do fade).`);
  if (otherTransitions) warnings.push(`${count(otherTransitions, "transição virou", "transições viraram")} dissolver (as outras não existem no formato).`);
  if (noHandle) warnings.push(`${count(noHandle, "transição ficou", "transições ficaram")} de fora: o vídeo anterior acaba bem no corte.`);
  if (noSize) warnings.push(`${count(noSize, "clipe foi", "clipes foram")} sem tamanho e posição: não foi possível ler o arquivo.`);
  if (state.tracks.some((track) => track.ducking)) warnings.push("O volume que abaixa sozinho sob a voz não vai: ajuste no outro editor.");
  return { text, warnings, clips: usable.size };
}

/** Trilha de vídeo que vai no EDL: a de baixo, entre as visíveis com clipes. */
export const edlTrack = (state: TimelineState) =>
  state.tracks.find((track) => track.kind === "video" && !track.hidden && state.clips.some((clip) => clip.trackId === track.id && !clip.text)) ?? null;

export function buildEdl(input: InterchangeInput): InterchangeResult {
  const { state, details, fps, name } = input;
  const { usable } = usableClips(input);
  const F = (seconds: number) => Math.round(seconds * fps);
  const track = edlTrack(state);
  const inTrack = state.clips.filter((clip) => clip.trackId === track?.id).sort((a, b) => a.start - b.start);
  const clips = inTrack.filter((clip) => usable.has(clip.id));
  const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "_");
  const tc = (frames: number) => framesToTimecode(frames, fps);
  const recordStart = 3600 * fps; // convenção: a montagem começa em 01:00:00:00
  const lines = [`TITLE: ${plain(name).slice(0, 70)}`, "FCM: NON-DROP FRAME", ""];
  let speeds = 0;
  clips.forEach((clip, i) => {
    const item = usable.get(clip.id)!, d = details.get(item.path!), speed = clipSpeed(clip);
    const start = F(clip.start), end = Math.max(start + 1, F(clipEnd(clip)));
    const origin = isStill(item) ? 0 : timecodeToFrames(d?.timecode ?? null, d?.fps ? Math.round(d.fps) : fps);
    // Timecode do arquivo, convertido para os quadros da montagem.
    const base = isStill(item) || !d?.fps ? origin : Math.round(origin / Math.round(d.fps) * fps);
    const sourceIn = base + (isStill(item) ? 0 : F(clip.inPoint)), sourceOut = sourceIn + Math.max(1, Math.round((end - start) * speed));
    const number = String(i + 1).padStart(3, "0");
    const sound = item.kind === "video" && (d?.hasAudio ?? true) && trackAudible(track!, state.tracks);
    const channel = (sound ? "AA/V" : "V").padEnd(5);
    const range = `${tc(sourceIn)} ${tc(sourceOut)} ${tc(recordStart + start)} ${tc(recordStart + end)}`;
    const effective = effectiveTransition(clip, state.clips);
    const from = effective && usable.has(effective.from.id) ? effective.from : null;
    if (from) {
      const at = tc(recordStart + start);
      const previous = clips.indexOf(from) >= 0 ? usable.get(from.id)! : item;
      const pd = details.get(previous.path!);
      const po = isStill(previous) ? 0 : pd?.fps ? Math.round(timecodeToFrames(pd.timecode, Math.round(pd.fps)) / Math.round(pd.fps) * fps) : 0;
      const cut = tc(po + (isStill(previous) ? 0 : F(from.inPoint)) + Math.max(1, Math.round((F(clipEnd(from)) - F(from.start)) * clipSpeed(from))));
      lines.push(`${number}  AX       ${channel} C        ${cut} ${cut} ${at} ${at}`);
      lines.push(`${number}  AX       ${channel} D    ${String(Math.min(999, F(effective!.transition.duration))).padStart(3, "0")} ${range}`);
      lines.push(`* FROM CLIP NAME: ${plain(previous.name)}`, `* TO CLIP NAME: ${plain(item.name)}`);
    } else {
      lines.push(`${number}  AX       ${channel} C        ${range}`);
      lines.push(`* FROM CLIP NAME: ${plain(item.name)}`);
    }
    if (Math.abs(speed - 1) > 1e-6) { speeds++; lines.push(`M2   AX       ${(speed * fps).toFixed(1).padStart(5, "0")}                ${tc(sourceIn)}`); }
    lines.push("");
  });
  const other = state.clips.filter((clip) => clip.trackId !== track?.id && !clip.text).length;
  const warnings = commonWarnings(inTrack.filter((clip) => !clip.text).length - clips.length, state.clips.filter((clip) => clip.text).length, state.captions.length);
  warnings.push("O EDL leva só os cortes: sem posição, efeitos nem volume.");
  if (other) warnings.push(`${count(other, "clipe de outra trilha ficou", "clipes de outras trilhas ficaram")} de fora (o EDL leva uma trilha de vídeo). Use o XML para levar tudo.`);
  if (speeds) warnings.push("Confira a velocidade dos clipes alterados: nem todo programa lê isso do EDL.");
  return { text: `${lines.join("\r\n")}\r\n`, warnings, clips: clips.length };
}
