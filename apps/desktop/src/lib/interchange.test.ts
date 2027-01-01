import { describe, expect, it } from "vitest";
import type { MediaItem, TimelineClip, TimelineState } from "../types";
import { basicMotion, buildEdl, buildFcpXml, framesToTimecode, pathUrl, timecodeToFrames, xmlRate, type MediaDetails } from "./interchange";

const media = [
  { id: "v", path: "D:\\Vídeos & Cia\\praia 1.mp4", name: "praia 1.mp4", kind: "video", duration: 20 },
  { id: "i", path: "D:\\foto.png", name: "foto.png", kind: "image" },
  { id: "a", path: "D:\\voz.wav", name: "voz.wav", kind: "audio", duration: 30 },
] as unknown as MediaItem[];
const details = new Map<string, MediaDetails>([
  [media[0].path!, { width: 1920, height: 1080, fps: 30000 / 1001, duration: 20, hasVideo: true, hasAudio: true, channels: 2, sampleRate: 48000, timecode: "10:00:00:00" }],
  [media[1].path!, { width: 1000, height: 1000, fps: 25, duration: null, hasVideo: true, hasAudio: false, channels: 0, sampleRate: 0, timecode: null }],
  [media[2].path!, { width: null, height: null, fps: null, duration: 30, hasVideo: false, hasAudio: true, channels: 1, sampleRate: 44100, timecode: null }],
]);
const track = (id: string, kind: string, extra = {}) => ({ id, kind, hidden: false, muted: false, locked: false, ...extra });
const input = (clips: Partial<TimelineClip>[], tracks = [track("V1", "video"), track("V2", "video"), track("A1", "audio")]) => ({
  state: { tracks, captions: [], clips: clips.map((clip, i) => ({ id: `c${i}`, trackId: "V1", mediaId: "v", start: 0, duration: 2, inPoint: 0, ...clip })) } as unknown as TimelineState,
  media, details, width: 1080, height: 1920, fps: 30, name: "Meu <vídeo> & cia",
});
const item = (xml: string, id: string) => new RegExp(`<clipitem id="${id}">.*?</clipitem>`, "s").exec(xml)![0];
const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)![1];

describe("XML para Premiere e DaVinci", () => {
  it("endereços e taxas de quadros", () => {
    expect(pathUrl("D:\\Vídeos & Cia\\praia 1.mp4")).toBe("file://localhost/D%3a/V%C3%ADdeos%20%26%20Cia/praia%201.mp4");
    expect(pathUrl("/Users/a/b.mov")).toBe("file://localhost/Users/a/b.mov");
    expect(pathUrl("\\\\nas\\pasta\\b.mov")).toBe("file://nas/pasta/b.mov");
    expect(xmlRate(29.97)).toEqual({ timebase: 30, ntsc: true });
    expect(xmlRate(23.976)).toEqual({ timebase: 24, ntsc: true });
    expect(xmlRate(30)).toEqual({ timebase: 30, ntsc: false });
    expect(framesToTimecode(3600 * 30 + 65 * 30 + 7, 30)).toBe("01:01:05:07");
    expect(timecodeToFrames("10:00:00:00", 30)).toBe(1080000);
    expect(timecodeToFrames("lixo", 30)).toBe(0);
  });

  it("corte simples: tempos, arquivo citado uma vez, vídeo ligado ao som estéreo", () => {
    const { text, warnings } = buildFcpXml(input([{ start: 1, duration: 2, inPoint: 5 }, { start: 3, duration: 1, inPoint: 9 }]));
    const v = item(text, "v-c0");
    expect([tag(v, "start"), tag(v, "end"), tag(v, "in"), tag(v, "out")]).toEqual(["30", "90", "150", "210"]);
    expect(text.match(/<pathurl>/g)).toHaveLength(1);
    expect(text).toContain("<name>Meu &lt;vídeo&gt; &amp; cia</name>");
    expect(v.match(/<link>/g)).toHaveLength(3);
    expect(item(text, "a2-c0")).toContain("<trackindex>2</trackindex></sourcetrack>");
    expect(warnings).toEqual([]);
  });

  it("velocidade: entrada e saída contam na velocidade nova", () => {
    const v = item(buildFcpXml(input([{ duration: 2, inPoint: 4, speed: 2 }])).text, "v-c0");
    expect([tag(v, "in"), tag(v, "out"), tag(v, "duration")]).toEqual(["60", "120", "300"]);
    expect(v).toContain("<parameterid>speed</parameterid><name>speed</name><valuemin>-100000</valuemin><valuemax>100000</valuemax><value>200</value>");
  });

  it("keyframes: posição, opacidade e volume viram pontos no tempo da mídia", () => {
    const line: [number, number, number, number] = [0, 0, 1, 1];
    const { text } = buildFcpXml(input([{ duration: 2, inPoint: 1, keys: {
      position: [{ t: 0, v: [0, 0], c: line }, { t: 1, v: [0.5, 0], c: line }],
      opacity: [{ t: 0.5, v: [1], c: "hold" }, { t: 1, v: [0.5], c: line }],
      volume: [{ t: 0, v: [0], c: line }, { t: 1, v: [1], c: line }],
    } }]));
    const points = (xml: string, id: string) => [...new RegExp(`<parameterid>${id}</parameterid>.*?</parameter>`, "s").exec(xml)![0].matchAll(/<when>(\d+)<\/when><value>(.*?)<\/value>/g)].map((match) => [Number(match[1]), match[2]]);
    const v = item(text, "v-c0");
    expect(points(v, "center")).toEqual([[30, "<horiz>0</horiz><vert>0</vert>"], [60, "<horiz>0.28125</horiz><vert>0</vert>"], [90, "<horiz>0.28125</horiz><vert>0</vert>"]]);
    expect(points(v, "opacity")).toEqual([[30, "100"], [45, "100"], [59, "100"], [60, "50"], [90, "50"]]);
    expect(points(item(text, "a1-c0"), "level")).toEqual([[30, "0"], [60, "1"], [90, "1"]]);
    expect(buildFcpXml(input([{ opacity: 0.4 }])).text).toMatch(/<name>Opacity<\/name><valuemin>0<\/valuemin><valuemax>100<\/valuemax><value>40<\/value><\/parameter>/);
  });

  it("transição: bordas -1 e sobra do clipe anterior; sem sobra, fica o corte", () => {
    const { text, warnings } = buildFcpXml(input([{ duration: 2 }, { start: 2, transition: { type: "push-left", duration: 0.5 } }]));
    const [a, b] = [item(text, "v-c0"), item(text, "v-c1")];
    expect([tag(a, "end"), tag(a, "out"), tag(b, "start"), tag(b, "in")]).toEqual(["-1", "75", "-1", "0"]);
    expect(text).toMatch(/<transitionitem>.*?<start>60<\/start><end>75<\/end><alignment>start<\/alignment>/s);
    expect(warnings.join()).toContain("dissolver");
    const none = buildFcpXml(input([{ duration: 2, inPoint: 18 }, { start: 2, transition: { type: "dissolve", duration: 0.5 } }]));
    expect(none.text).not.toContain("<transitionitem>");
    expect(none.warnings.join()).toContain("acaba bem no corte");
  });

  it("tamanho e posição: escala sobre o tamanho original", () => {
    const clip = { fit: "contain", placement: { x: 0.25, y: 0, scale: 1, rotation: 0 } } as TimelineClip;
    const m = basicMotion(clip, { width: 1920, height: 1080 }, { width: 1080, height: 1920 });
    expect(m.from.scale).toBeCloseTo(56.25);
    expect(m.from.horiz).toBeCloseTo(270 / 1920);
    // Corte da metade direita, preenchendo: o pedaço cortado fica no centro.
    const c = basicMotion({ fit: "cover", crop: { x: 0.5, y: 0, w: 0.5, h: 1 } } as TimelineClip, { width: 1920, height: 1080 }, { width: 1080, height: 1920 });
    expect(c.from.scale).toBeCloseTo(1920 / 1080 * 100);
    expect(c.from.horiz).toBeCloseTo(-0.25 * 1920 / 1080);
  });

  it("trilha oculta e muda vão desligadas; volume e fades em níveis", () => {
    const { text } = buildFcpXml(input([{ trackId: "V2" }, { trackId: "A1", mediaId: "a", duration: 10, volume: 0.5, fadeIn: 1 }],
      [track("V1", "video"), track("V2", "video", { hidden: true, muted: true }), track("A1", "audio")]));
    expect(text.match(/<enabled>FALSE<\/enabled>/g)).toHaveLength(3); // V2 + par de som dela
    expect(item(text, "a1-c1")).toContain("<keyframe><when>0</when><value>0</value></keyframe><keyframe><when>30</when><value>0.5</value></keyframe>");
    expect(text).toContain('premiereTrackType="Mono"');
  });

  it("textos, mídias perdidas e efeitos geram avisos", () => {
    const { text, warnings, clips } = buildFcpXml(input([{ text: {} as any, mediaId: "" }, { mediaId: "sumiu" }, { blur: 0.5 }]));
    expect(clips).toBe(1);
    expect(warnings).toHaveLength(3);
    expect(text).not.toContain("NaN");
  });
});

describe("EDL", () => {
  it("um evento por corte, com o timecode do arquivo", () => {
    const { text, warnings } = buildEdl(input([{ duration: 2, inPoint: 1 }, { start: 2, mediaId: "i", transition: { type: "dissolve", duration: 0.5 } }, { trackId: "A1", mediaId: "a" }]));
    expect(text).toContain("001  AX       AA/V  C        10:00:01:00 10:00:03:00 01:00:00:00 01:00:02:00\r\n* FROM CLIP NAME: praia 1.mp4");
    expect(text).toContain("002  AX       V     C        10:00:03:00 10:00:03:00 01:00:02:00 01:00:02:00");
    expect(text).toContain("002  AX       V     D    015 00:00:00:00 00:00:02:00 01:00:02:00 01:00:04:00");
    expect(warnings.join()).toContain("1 clipe de outra trilha");
  });
});
