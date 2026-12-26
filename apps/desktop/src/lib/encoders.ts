import type { RenderSettings } from "./render";

/**
 * Codificadores de H.264 da exportação. A placa de vídeo só codifica: a montagem (camadas, cor, textos) é sempre do processador.
 * Os números de qualidade foram medidos para dar o mesmo resultado do x264 (NVIDIA e Intel; AMD é estimativa).
 */
export type EncoderId = "nvenc" | "amf" | "qsv";
export const ENCODER_LABELS: Record<EncoderId, string> = { nvenc: "placa de vídeo NVIDIA", amf: "placa de vídeo AMD", qsv: "placa de vídeo Intel" };

type Quality = Pick<RenderSettings, "crf" | "preset">;
const pick = (preset: string, fast: string, normal: string, slow: string) => preset === "veryfast" ? fast : preset === "slow" ? slow : normal;

export const cpuArgs = ({ crf, preset }: Quality) => ["-c:v", "libx264", "-preset", preset, "-crf", String(crf), "-pix_fmt", "yuv420p"];

export function gpuArgs(id: EncoderId, { crf, preset }: Quality): string[] {
  if (id === "nvenc") return ["-c:v", "h264_nvenc", "-preset", pick(preset, "p2", "p5", "p7"), "-tune", "hq", "-rc", "vbr", "-cq", String(crf + 6), "-b:v", "0",
    "-spatial-aq", "1", "-temporal-aq", "1", "-rc-lookahead", "20", "-bf", "3", "-b_ref_mode", "middle", "-pix_fmt", "yuv420p"];
  if (id === "qsv") return ["-c:v", "h264_qsv", "-preset", pick(preset, "veryfast", "medium", "slow"), "-global_quality", String(crf), "-look_ahead", "0", "-bf", "3", "-pix_fmt", "nv12"];
  return ["-c:v", "h264_amf", "-quality", pick(preset, "speed", "balanced", "quality"), "-rc", "cqp", "-qp_i", String(crf), "-qp_p", String(crf + 2), "-pix_fmt", "yuv420p"];
}

/** Ordem de preferência: placa dedicada antes da integrada. */
export const encoderCandidates = (quality: Quality) => (["nvenc", "amf", "qsv"] as const).map((id) => ({ id, args: gpuArgs(id, quality) }));
