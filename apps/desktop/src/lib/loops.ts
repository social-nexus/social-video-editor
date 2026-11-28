import type { ClipLoop, LoopType } from "../types";

/**
 * Efeitos contínuos: repetem enquanto o clipe está na tela (somam-se às animações).
 * A mesma conta serve o preview (números) e a exportação (expressões do ffmpeg, `t` = segundos do clipe).
 */
export const LOOP_TYPES: { id: LoopType; label: string }[] = [
  { id: "pulse", label: "Pulsar" },
  { id: "heartbeat", label: "Batida de coração" },
  { id: "float", label: "Flutuar" },
  { id: "shake", label: "Tremer" },
  { id: "blink", label: "Piscar" },
];

export const DEFAULT_LOOP: Omit<ClipLoop, "type"> = { speed: 1, strength: 1 };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

export const makeLoop = (type: LoopType, speed = 1, strength = 1): ClipLoop =>
  ({ type, speed: round2(clamp(speed, 0.25, 4)), strength: round2(clamp(strength, 0.1, 2)) });

export function validLoop(value: any): ClipLoop | null {
  if (!LOOP_TYPES.some((entry) => entry.id === value?.type)) return null;
  const speed = Number(value.speed), strength = Number(value.strength);
  return makeLoop(value.type, Number.isFinite(speed) ? speed : 1, Number.isFinite(strength) ? strength : 1);
}

export type LoopState = { opacity: number; scale: number; x: number; y: number };
const REST: LoopState = { opacity: 1, scale: 1, x: 0, y: 0 };

/** Frequências (voltas por segundo, com speed = 1) e amplitudes (com strength = 1). */
const PULSE = { f: 1, a: 0.07 };
const HEART = { f: 1.1, a: 0.09 };
const FLOAT = { f: 0.45, a: 0.012 };
const SHAKE = { fx: 7, fy: 9, ax: 0.006, ay: 0.005 };
const BLINK = { f: 0.8, a: 0.45 };

/** Estado do efeito contínuo `t` segundos depois do começo do clipe. */
export function loopState(loop: ClipLoop | undefined, t: number): LoopState {
  if (!loop) return REST;
  const k = loop.strength, s = loop.speed, tau = 2 * Math.PI;
  switch (loop.type) {
    case "pulse": return { ...REST, scale: 1 + PULSE.a * k * (1 - Math.cos(tau * PULSE.f * s * t)) / 2 };
    case "heartbeat": return { ...REST, scale: 1 + HEART.a * k * Math.max(0, Math.sin(tau * HEART.f * s * t)) ** 6 };
    case "float": return { ...REST, y: -FLOAT.a * k * Math.sin(tau * FLOAT.f * s * t) };
    case "shake": return { ...REST, x: SHAKE.ax * k * Math.sin(tau * SHAKE.fx * s * t), y: SHAKE.ay * k * Math.sin(tau * SHAKE.fy * s * t) };
    case "blink": return { ...REST, opacity: 1 - Math.min(0.9, BLINK.a * k) * (1 - Math.cos(tau * BLINK.f * s * t)) / 2 };
    default: return REST;
  }
}

const n = (value: number) => {
  const fixed = (Math.round(value * 1e6) / 1e6).toFixed(6).replace(/\.?0+$/, "");
  return fixed === "-0" || fixed === "" ? "0" : fixed;
};

/** As mesmas contas em expressões do ffmpeg (`t` = segundos desde o começo do clipe). */
export function loopExpr(loop: ClipLoop | undefined): { opacity: string; scale: string; x: string; y: string } {
  const still = { opacity: "1", scale: "1", x: "0", y: "0" };
  if (!loop) return still;
  const k = loop.strength, s = loop.speed;
  const w = (f: number) => `${n(2 * Math.PI * f * s)}*t`;
  switch (loop.type) {
    case "pulse": return { ...still, scale: `(1+${n(PULSE.a * k / 2)}*(1-cos(${w(PULSE.f)})))` };
    case "heartbeat": return { ...still, scale: `(1+${n(HEART.a * k)}*pow(max(0,sin(${w(HEART.f)})),6))` };
    case "float": return { ...still, y: `(-${n(FLOAT.a * k)}*sin(${w(FLOAT.f)}))` };
    case "shake": return { ...still, x: `(${n(SHAKE.ax * k)}*sin(${w(SHAKE.fx)}))`, y: `(${n(SHAKE.ay * k)}*sin(${w(SHAKE.fy)}))` };
    case "blink": return { ...still, opacity: `(1-${n(Math.min(0.9, BLINK.a * k) / 2)}*(1-cos(${w(BLINK.f)})))` };
    default: return still;
  }
}

/** O efeito mexe na opacidade (precisa misturar com as camadas de baixo o clipe todo). */
export const loopFades = (loop: ClipLoop | undefined) => loop?.type === "blink";
