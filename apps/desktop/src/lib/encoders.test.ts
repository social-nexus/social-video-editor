import { describe, expect, it } from "vitest";
import { cpuArgs, encoderCandidates, gpuArgs } from "./encoders";
import { buildRenderPlan } from "./render";
import { loadExportSettings } from "./settings";

const quality = { crf: 21, preset: "medium" };
const after = (args: string[], name: string) => args[args.indexOf(name) + 1];

describe("codificadores", () => {
  it("cada placa recebe a qualidade equivalente à do processador", () => {
    expect(after(cpuArgs(quality), "-crf")).toBe("21");
    expect(after(gpuArgs("nvenc", quality), "-cq")).toBe("27");
    expect(after(gpuArgs("qsv", quality), "-global_quality")).toBe("21");
    expect(after(gpuArgs("nvenc", { crf: 21, preset: "slow" }), "-preset")).toBe("p7");
    expect(encoderCandidates(quality).map(({ id }) => id)).toEqual(["nvenc", "amf", "qsv"]);
  });

  it("o plano leva os dois caminhos, iguais fora o codificador", () => {
    const settings = { width: 100, height: 100, fps: 30, ...quality };
    const plan = (encoder: "nvenc" | null) => buildRenderPlan({ tracks: [], clips: [], captions: [] }, [], new Map(), { ...settings, encoder }, 3);
    const cpu = plan(null), gpu = plan("nvenc");
    expect(cpu.fallbackArgs).toBeNull();
    expect(cpu.outputArgs).toContain("libx264");
    expect(gpu.outputArgs).toContain("h264_nvenc");
    expect(gpu.fallbackArgs).toEqual(cpu.outputArgs);
  });

  it("usa a placa por padrão, e quem escolheu o processador continua nele", () => {
    const stored = (value: string) => ({ getItem: () => value, setItem: () => undefined });
    expect(loadExportSettings(stored("{}")).gpu).toBe(true);
    expect(loadExportSettings(stored('{"gpu":false}')).gpu).toBe(false);
  });
});
