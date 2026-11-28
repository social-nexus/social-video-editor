import { describe, expect, it } from "vitest";
import { encodeWav, peakDb, recordingFileName } from "./recorder";

describe("gravação em WAV", () => {
  it("cabeçalho PCM 16 bits mono com a taxa e o tamanho certos", () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 0.5, 2]), 48000);
    const view = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
    expect([text(0), text(8), text(12), text(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(view.getUint32(4, true)).toBe(36 + 10);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(40, true)).toBe(10);
    expect([0, 1, 2, 3, 4].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 16384, 32767]);
  });
  it("nome com data e hora, só letras seguras", () => {
    expect(recordingFileName(new Date(2026, 10, 28, 9, 5, 3))).toBe("narracao-2026-11-28_09-05-03.wav");
    expect(recordingFileName()).toMatch(/^[a-z0-9_-]+\.wav$/);
  });
  it("medidor em dB", () => {
    expect(peakDb(1)).toBe(0);
    expect(peakDb(0)).toBe(-60);
    expect(peakDb(0.5)).toBeCloseTo(-6.02, 1);
  });
});
