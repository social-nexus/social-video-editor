import { describe, expect, it } from "vitest";
import { applyLut, lutFilters, lutName, parseCube, sampleLut, toCube, validLut } from "./lut";

/** .cube 3D a partir de uma função de cor. */
const cube = (size: number, fn: (r: number, g: number, b: number) => number[], header = "") => {
  const lines = [`TITLE "Teste"`, "# comentário", header, `LUT_3D_SIZE ${size}`].filter(Boolean);
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++)
    lines.push(fn(r / (size - 1), g / (size - 1), b / (size - 1)).join(" "));
  return lines.join("\r\n");
};
const sample = (text: string, r: number, g: number, b: number) => {
  const out: [number, number, number] = [0, 0, 0];
  sampleLut(parseCube(text), r, g, b, out);
  return out;
};
const close = (actual: number[], expected: number[], digits = 4) => actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], digits));

describe("LUT .cube", () => {
  it("lê um cubo 3D com o vermelho variando mais rápido", () => {
    close(sample(cube(3, (r, g, b) => [g, b, r]), 0.2, 0.55, 0.9), [0.55, 0.9, 0.2]);
  });

  it("interpola certo em qualquer ordem dos canais e nas bordas", () => {
    const text = cube(5, (r, g, b) => [r * 0.5 + g * 0.5, 1 - g, b * 0.3 + r * 0.7]);
    for (const [r, g, b] of [[0.1, 0.2, 0.33], [0.33, 0.2, 0.1], [0.2, 0.33, 0.1], [0.1, 0.33, 0.2], [0.2, 0.1, 0.33], [0.33, 0.1, 0.2], [0, 0, 0], [1, 1, 1], [1, 0, 0.5]])
      close(sample(text, r, g, b), [r * 0.5 + g * 0.5, 1 - g, b * 0.3 + r * 0.7]);
  });

  it("converte LUT 1D", () => {
    const text = "LUT_1D_SIZE 3\n0 0 1\n0.25 0.5 0.5\n1 1 0\n";
    close(sample(text, 0.5, 0.5, 0.25), [0.25, 0.5, 0.75]);
  });

  it("respeita a faixa de entrada", () => {
    const text = cube(3, (r, g, b) => [r, g, b], "DOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2");
    close(sample(text, 1, 0.5, 0), [0.5, 0.25, 0]);
  });

  it("recusa arquivos que não servem", () => {
    expect(() => parseCube("oi")).toThrow("não parece");
    expect(() => parseCube("LUT_3D_SIZE 2\n0 0 0\n")).toThrow("incompleto");
    expect(() => parseCube("LUT_3D_SIZE 999\n")).toThrow("não suportado");
  });

  it("a intensidade mistura com o original e não mexe na transparência", () => {
    const lut = parseCube(cube(2, (r, g, b) => [1 - r, 1 - g, 1 - b]));
    const run = (strength: number) => { const data = new Uint8ClampedArray([200, 100, 0, 77]); applyLut(data, lut, strength); return [...data]; };
    expect(run(1)).toEqual([55, 155, 255, 77]);
    expect(run(0)).toEqual([200, 100, 0, 77]);
    expect(run(0.5)).toEqual([127, 127, 127, 77]);
  });

  it("o .cube gravado com intensidade dá o mesmo resultado do preview", () => {
    const lut = parseCube(cube(9, (r, g, b) => [r * r, Math.sqrt(g), b * 0.8]));
    const baked = parseCube(toCube(lut, 0.4));
    const a = new Uint8ClampedArray([12, 130, 240, 255]), b = new Uint8ClampedArray(a);
    applyLut(a, lut, 0.4);
    applyLut(b, baked);
    a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(1));
  });

  it("valida o projeto e escapa o caminho para o ffmpeg", () => {
    expect(validLut({ path: "D:\\LUTs\\Cine Look.cube", strength: 3 })).toEqual({ path: "D:\\LUTs\\Cine Look.cube", name: "Cine Look", strength: 1 });
    expect(validLut({ path: "x.txt" })).toBeNull();
    expect(lutName("/a/b/Filme.CUBE")).toBe("Filme");
    expect(lutFilters("/a/it's.cube")[1]).toContain(String.raw`it'\\\''s`);
    expect(lutFilters("C:\\Temp\\lut_0.cube")[1]).toBe("lut3d=file='C\\:/Temp/lut_0.cube':interp=tetrahedral");
  });
});
