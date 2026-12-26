import { describe, expect, it } from "vitest";
import { captionWords } from "./captionWords";
import { retimeCaption, validWordTimes } from "./captionTimes";
import { shiftCaptions } from "./captions";
import { buildSpeechCaptions, placeCaptions, speechRanges, speechSources, wordsOfCaptions, wordsOnTimeline } from "./speech";
import { alignTokens, closeWindow, logMel, loopStart, melFilters, nextToken, powerSpectrum, splitWords, tokenBytes, trimToSound, type SpeechWord } from "./speechCore";
import type { Caption, MediaItem, TimelineClip } from "../types";

const say = (text: string, start = 0, each = 0.3): SpeechWord[] => text.split(" ").map((word, index) => ({ text: word, start: start + index * each, end: start + (index + 1) * each }));
const clip = (change: Partial<TimelineClip>) => ({ id: "c", mediaId: "m", trackId: "A1", start: 0, duration: 10, inPoint: 0, ...change }) as TimelineClip;
let id = 0;
const newId = () => String(id++);

describe("som para o modelo", () => {
  it("a transformada rápida dá o mesmo que a conta direta", () => {
    const frame = Float64Array.from({ length: 400 }, (_, i) => Math.sin(i * 0.37) + 0.3 * Math.cos(i * 1.9));
    const power = new Float64Array(201);
    powerSpectrum(frame, power);
    for (const bin of [0, 1, 19, 20, 23, 121, 200]) {
      let re = 0, im = 0;
      frame.forEach((value, i) => { re += value * Math.cos(2 * Math.PI * bin * i / 400); im -= value * Math.sin(2 * Math.PI * bin * i / 400); });
      expect(power[bin]).toBeCloseTo(re * re + im * im, 6);
    }
  });

  it("um tom acende a faixa certa e o silêncio fica no mínimo", () => {
    const filters = melFilters(128);
    const mel = logMel(Float32Array.from({ length: 16000 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / 16000)), filters);
    const column = Array.from({ length: 128 }, (_, band) => mel[band * 3000 + 50]);
    const top = column.indexOf(Math.max(...column));
    const hz = (filters[top].first + filters[top].weights.length / 2) * 40;
    expect(Math.abs(hz - 1000)).toBeLessThan(60);
    expect(mel[top * 3000 + 2500]).toBeCloseTo(Math.max(...column) - 2, 4);
  });
});

describe("decodificação", () => {
  const tokens = { eot: 10, noTimestamps: 19, firstTime: 20, suppress: [], suppressFirst: [] };
  const logits = (best: Record<number, number>) => { const all = new Float32Array(120).fill(-20); for (const [at, value] of Object.entries(best)) all[Number(at)] = value; return all; };
  it("começa por uma marca de tempo, que fecha em par e nunca volta", () => {
    expect(nextToken(logits({ 3: 9, 25: 5 }), [], tokens)).toBe(25);
    expect(nextToken(logits({ 3: 4, 30: 9 }), [25], tokens)).toBe(3);
    expect(nextToken(logits({ 3: 9, 24: 8, 40: 5 }), [25, 3, 40], tokens)).toBe(40);
    expect(nextToken(logits({ 30: 9, 45: 8.9 }), [25, 3, 40, 40, 4], tokens)).toBe(45);
  });
  it("percebe quando o modelo entra em círculo", () => {
    expect(loopStart([1, 2, 3, 4, 5, 6, 7])).toBeNull();
    expect(loopStart([1, ...Array(4).fill([7, 8, 9]).flat()])).toBe(4);
    expect(loopStart([5, 5, 5])).toBeNull();
  });
  it("a frase cortada no fim da janela fica para a próxima", () => {
    expect(closeWindow([20, 1, 2, 60, 60, 3, 4], 20, 30)).toEqual({ keep: [1, 2], advance: 0.8 });
    expect(closeWindow([20, 1, 2, 60], 20, 30)).toEqual({ keep: [1, 2], advance: 30 });
    expect(closeWindow([20, 1, 60, 60, 3, 90], 20, 30)).toEqual({ keep: [1, 4], advance: 30 });
  });
  it("junta os pedaços em palavras, com acentos e pontuação", () => {
    const bytes = tokenBytes({ "Ġch": 0, "Ã": 1, "£": 2, "o": 3, ",": 4, "Ġe": 5, "Ġ!": 6 });
    expect(splitWords([0, 1, 2, 3, 4, 5, 6], bytes)).toEqual([{ text: "chão,", tokens: 5 }, { text: "e!", tokens: 2 }]);
  });
  it("acha quando cada palavra começa e tira a pausa do fim dela", () => {
    const head = new Float32Array(3 * 30);
    [[0, 8], [8, 20], [20, 30]].forEach(([from, to], row) => { for (let at = from; at < to; at++) head[row * 30 + at] = 1; });
    expect(alignTokens([head], 3, 30, 30)).toEqual([0, 8, 20]);
    const levels = Array.from({ length: 200 }, (_, i) => i < 50 ? -20 : -80);
    expect(trimToSound([{ text: "a", start: 0.1, end: 2 }], levels, -40)[0].end).toBeCloseTo(0.57, 5);
  });
});

describe("da fala para as legendas", () => {
  it("ouve cada trecho uma vez e leva as palavras para o lugar delas na timeline", () => {
    const clips = [clip({ id: "a", start: 0, duration: 2, inPoint: 10 }), clip({ id: "b", start: 2, duration: 2, inPoint: 13 }), clip({ id: "x", start: 8, duration: 1, inPoint: 60, speed: 2 })];
    expect(speechRanges(clips)).toEqual([{ mediaId: "m", start: 10, end: 15 }, { mediaId: "m", start: 60, end: 62 }]);
    const words = wordsOnTimeline(clips, new Map([["m", [{ text: "um", start: 10.5, end: 11 }, { text: "cortada", start: 12.2, end: 12.8 }, { text: "dois", start: 12.9, end: 13.5 }, { text: "três", start: 61, end: 61.5 }]]]));
    expect(words.map((word) => [word.text, word.start])).toEqual([["um", 0.5], ["dois", 2], ["três", 8.5]]);
  });

  it("quebra em frases e pausas, sem palavra sozinha no fim", () => {
    const made = buildSpeechCaptions([...say("Ele esticou o braço para desligar, mas o botão não respondia."), ...say("Outra frase", 6)], 34, newId);
    expect(made.map((caption) => caption.text)).toEqual(["Ele esticou o braço para desligar,", "mas o botão não respondia.", "Outra frase"]);
    for (const caption of made) expect(captionWords(caption)).toHaveLength(caption.words!.length);
    expect(made[0].end).toBeLessThanOrEqual(made[1].start);
    expect(made[1].end).toBeCloseTo(3.5, 5);
  });

  it("não termina a legenda em palavras que puxam a próxima", () => {
    const made = buildSpeechCaptions(say("Paliteiro apertou com força e o despertador só aumentou o volume do alarme."), 40, newId);
    expect(made.map((caption) => caption.text)).toEqual(["Paliteiro apertou com força", "e o despertador só aumentou", "o volume do alarme."]);
  });

  it("dividir de novo mantém o texto e o tempo das palavras", () => {
    const short = buildSpeechCaptions(say("Paliteiro abriu um olho e percebeu que estava atrasado."), 24, newId);
    const long = buildSpeechCaptions(wordsOfCaptions(short), 64, newId);
    expect(long).toHaveLength(1);
    expect(captionWords(long[0]).map((word) => Math.round(word.start * 10))).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24]);
  });

  it("troca só as legendas do trecho transcrito", () => {
    const old: Caption[] = [{ id: "1", start: 1, end: 2, text: "sai" }, { id: "2", start: 20, end: 21, text: "fica" }];
    expect(placeCaptions(old, [{ id: "3", start: 0, end: 1, text: "nova" }], [clip({})]).map((caption) => caption.id)).toEqual(["3", "2"]);
  });

  it("sugere a trilha de áudio com som e ignora imagens e clipes mudos", () => {
    const media = [{ id: "m", name: "voz.wav", kind: "audio" }, { id: "v", name: "v.mp4", kind: "video" }, { id: "i", name: "i.png", kind: "image" }] as MediaItem[];
    const track = (name: string, kind: "video" | "audio", muted = false) => ({ id: name, kind, muted, hidden: false, locked: false });
    const state = { tracks: [track("V1", "video"), track("A1", "audio"), track("A2", "audio", true)], captions: [],
      clips: [clip({ id: "v", mediaId: "v", trackId: "V1" }), clip({ id: "i", mediaId: "i", trackId: "V1" }), clip({}), clip({ id: "c2", trackId: "A2" }), clip({ id: "z", start: 20, volume: 0 })] };
    const sources = speechSources(state, media, "v", (entry) => entry.id);
    expect(sources.map((source) => [source.id, source.clips.length])).toEqual([["clip", 1], ["A1", 1], ["V1", 1], ["A2", 1]]);
  });
});

describe("tempo das palavras acompanha a edição", () => {
  const caption: Caption = { id: "1", start: 10, end: 14, text: "o palito abriu um olho", words: [0, 0.5, 1.5, 2.5, 3] };
  const starts = (entry: Caption) => captionWords(entry).map((word) => Math.round(word.start * 100) / 100);
  it("usa o tempo medido", () => expect(starts(caption)).toEqual([10, 10.5, 11.5, 12.5, 13]));
  it("corrigir palavras não mexe nas outras", () => {
    expect(starts(retimeCaption(caption, { ...caption, text: "O Paliteiro abriu um olho!" }))).toEqual([10, 10.5, 11.5, 12.5, 13]);
    const more = starts(retimeCaption(caption, { ...caption, text: "o senhor palito abriu um olho" }));
    expect([more.length, more[3], more[4], more[5]]).toEqual([6, 11.5, 12.5, 13]);
    expect(starts(retimeCaption(caption, { ...caption, text: "o palito abriu" }))).toEqual([10, 10.5, 11.5]);
    expect(retimeCaption(caption, { ...caption, text: "" }).words).toEqual([]);
  });
  it("mover leva as palavras; puxar o começo mantém a hora delas", () => {
    expect(starts(retimeCaption(caption, { ...caption, start: 12, end: 16 }))).toEqual([12, 12.5, 13.5, 14.5, 15]);
    expect(starts(retimeCaption(caption, { ...caption, start: 10.2 }))).toEqual([10.2, 10.5, 11.5, 12.5, 13]);
    expect(starts(shiftCaptions([caption], -0.5)[0])).toEqual([9.5, 10, 11, 12, 12.5]);
  });
  it("recusa listas estragadas de um projeto", () => {
    expect(validWordTimes([0, 1, 2])).toEqual({ words: [0, 1, 2] });
    for (const bad of [null, [], [1, 0], [0, "1"], [-1]]) expect(validWordTimes(bad)).toEqual({});
  });
});
