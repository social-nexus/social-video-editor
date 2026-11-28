import type { ClipAnimation, ClipLoop, ClipPlacement, ClipText, TextStyle } from "../types";
import { DEFAULT_FONT, fontWeights, nearestWeight } from "./fonts";
import { makeAnimation } from "./animations";
import { makeLoop } from "./loops";

/**
 * Textos (títulos, chamadas, apresentações): clipes numa trilha de vídeo, sem arquivo de mídia.
 * O editor desenha o texto (textRender.ts) no preview e na exportação.
 */
export const DEFAULT_TEXT_DURATION = 4;
export const TEXT_MEDIA_ID = "";

export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: DEFAULT_FONT, size: 7, weight: 800, italic: false, uppercase: false,
  color: "#ffffff", gradient: "", align: "center", letterSpacing: 0, lineHeight: 1.15,
  outline: 0, outlineColor: "#000000", shadow: 0.12, shadowOffset: 0.05, shadowColor: "#000000",
  background: "none", backgroundColor: "#000000", backgroundOpacity: 0.7,
};

export const makeText = (content = "Seu texto aqui", style: Partial<TextStyle> = {}): ClipText =>
  ({ content, style: { ...DEFAULT_TEXT_STYLE, ...style }, typewriter: 0 });

const isColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const num = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

/** Estilo salvo no projeto, validado (campos ruins voltam ao padrão). */
export function validTextStyle(value: any): TextStyle {
  const d = DEFAULT_TEXT_STYLE;
  const font = typeof value?.font === "string" && value.font.trim() ? value.font.trim().slice(0, 80) : d.font;
  return {
    font,
    size: num(value?.size, 1, 40, d.size),
    weight: nearestWeight(font, num(value?.weight, 100, 900, d.weight)),
    italic: Boolean(value?.italic),
    uppercase: Boolean(value?.uppercase),
    color: isColor(value?.color) ? value.color : d.color,
    gradient: isColor(value?.gradient) ? value.gradient : "",
    align: ["left", "center", "right"].includes(value?.align) ? value.align : d.align,
    letterSpacing: num(value?.letterSpacing, -0.1, 0.5, d.letterSpacing),
    lineHeight: num(value?.lineHeight, 0.7, 2.5, d.lineHeight),
    outline: num(value?.outline, 0, 0.3, d.outline),
    outlineColor: isColor(value?.outlineColor) ? value.outlineColor : d.outlineColor,
    shadow: num(value?.shadow, 0, 1, d.shadow),
    shadowOffset: num(value?.shadowOffset, 0, 0.3, d.shadowOffset),
    shadowColor: isColor(value?.shadowColor) ? value.shadowColor : d.shadowColor,
    background: ["none", "box", "pill", "bar"].includes(value?.background) ? value.background : d.background,
    backgroundColor: isColor(value?.backgroundColor) ? value.backgroundColor : d.backgroundColor,
    backgroundOpacity: num(value?.backgroundOpacity, 0, 1, d.backgroundOpacity),
  };
}

export function validText(value: any): ClipText | null {
  if (!value || typeof value.content !== "string") return null;
  return { content: value.content.slice(0, 2000), style: validTextStyle(value.style), typewriter: Math.round(num(value.typewriter, 0, 10, 0) * 100) / 100 };
}

/** Peso que a fonte nova aceita (troca de fonte mantém o mais próximo). */
export const withFont = (style: TextStyle, font: string): TextStyle => ({ ...style, font, weight: nearestWeight(font, style.weight) });
export { fontWeights };

/** Texto como é desenhado (maiúsculas aplicadas). */
export const displayedText = (text: ClipText) => text.style.uppercase ? text.content.toLocaleUpperCase("pt-BR") : text.content;

/** Letras (sem contar quebras de linha) — a máquina de escrever revela uma por vez. */
export const typewriterSteps = (text: ClipText) => Array.from(displayedText(text).replace(/\n/g, "")).length;

/** Quantas letras aparecem `elapsed` segundos depois do começo (Infinity = todas). */
export function typedChars(text: ClipText, elapsed: number): number {
  if (!(text.typewriter > 0)) return Infinity;
  const steps = typewriterSteps(text);
  if (elapsed >= text.typewriter) return Infinity;
  return Math.max(0, Math.min(steps, Math.floor(steps * Math.max(0, elapsed) / text.typewriter)));
}

/** Primeira linha do texto, para o nome do clipe na timeline. */
export const textLabel = (text: ClipText) => text.content.split("\n").find((line) => line.trim())?.trim() || "Texto";

/** Modelos prontos: estilo, animações e posição de um texto novo. */
export type TextTemplate = {
  id: string;
  name: string;
  group: "Títulos" | "Chamadas" | "Apresentação" | "Legenda";
  content: string;
  style: Partial<TextStyle>;
  typewriter?: number;
  animIn?: ClipAnimation;
  animOut?: ClipAnimation;
  loop?: ClipLoop;
  placement?: ClipPlacement;
};

const at = (y: number, x = 0): ClipPlacement => ({ x, y, scale: 1, rotation: 0 });

export const TEXT_TEMPLATES: TextTemplate[] = [
  { id: "impact", name: "Impacto", group: "Títulos", content: "TÍTULO FORTE",
    style: { font: "Anton", size: 10, weight: 400, uppercase: true, outline: 0.06, shadow: 0.2, shadowOffset: 0.06 },
    animIn: makeAnimation("pop", 0.45), animOut: makeAnimation("zoom-in", 0.35) },
  { id: "clean", name: "Moderno", group: "Títulos", content: "Título moderno",
    style: { font: "Montserrat", size: 8, weight: 800, shadow: 0.15 }, animIn: makeAnimation("slide-up", 0.5), animOut: makeAnimation("fade", 0.4) },
  { id: "elegant", name: "Elegante", group: "Títulos", content: "Um título elegante",
    style: { font: "Playfair Display", size: 7, weight: 700, italic: true, letterSpacing: 0.02, shadow: 0.1 },
    animIn: makeAnimation("fade", 0.9), animOut: makeAnimation("fade", 0.7) },
  { id: "gradient", name: "Degradê", group: "Títulos", content: "DEGRADÊ",
    style: { font: "Poppins", size: 11, weight: 900, color: "#fde047", gradient: "#ec4899", shadow: 0.18 },
    animIn: makeAnimation("zoom-out", 0.5), animOut: makeAnimation("fade", 0.4) },
  { id: "comic", name: "Quadrinhos", group: "Títulos", content: "POW!",
    style: { font: "Bangers", size: 13, weight: 400, color: "#facc15", outline: 0.09, letterSpacing: 0.04, shadow: 0, shadowOffset: 0 },
    animIn: makeAnimation("pop", 0.4), loop: makeLoop("shake", 1, 0.6) },
  { id: "neon", name: "Neon", group: "Títulos", content: "NEON",
    style: { font: "Righteous", size: 10, weight: 400, color: "#fdf4ff", shadow: 0.45, shadowOffset: 0, shadowColor: "#ec4899", outline: 0.025, outlineColor: "#f472b6" },
    animIn: makeAnimation("fade", 0.6), loop: makeLoop("blink", 0.7, 0.4) },
  { id: "subscribe", name: "Inscreva-se", group: "Chamadas", content: "INSCREVA-SE",
    style: { font: "Luckiest Guy", size: 6, weight: 400, background: "pill", backgroundColor: "#dc2626", backgroundOpacity: 1, shadow: 0.15 },
    animIn: makeAnimation("pop", 0.4), animOut: makeAnimation("zoom-out", 0.3), loop: makeLoop("pulse"), placement: at(0.3) },
  { id: "callout", name: "Chamada amarela", group: "Chamadas", content: "NÃO PERCA!",
    style: { font: "Bebas Neue", size: 11, weight: 400, color: "#111111", background: "box", backgroundColor: "#facc15", backgroundOpacity: 1, shadow: 0, letterSpacing: 0.03 },
    animIn: makeAnimation("slide-right", 0.4), animOut: makeAnimation("slide-left", 0.4), loop: makeLoop("heartbeat", 0.8, 0.7) },
  { id: "arrow", name: "Link na bio", group: "Chamadas", content: "LINK NA BIO ↓",
    style: { font: "Oswald", size: 6, weight: 700, uppercase: true, letterSpacing: 0.06, shadow: 0.2 },
    animIn: makeAnimation("slide-up", 0.4), loop: makeLoop("float", 1.4, 1.5), placement: at(0.32) },
  { id: "lower-third", name: "Faixa com nome", group: "Apresentação", content: "Nome da pessoa\nCargo ou @perfil",
    style: { font: "Montserrat", size: 4.2, weight: 700, align: "left", background: "box", backgroundColor: "#111118", backgroundOpacity: 0.85, shadow: 0, lineHeight: 1.3 },
    animIn: makeAnimation("slide-right", 0.5), animOut: makeAnimation("slide-left", 0.4), placement: at(0.3, -0.12) },
  { id: "intro", name: "Abertura", group: "Apresentação", content: "APRESENTA",
    style: { font: "Inter", size: 5, weight: 600, letterSpacing: 0.4, shadow: 0.1 },
    animIn: makeAnimation("fade", 1), animOut: makeAnimation("fade", 0.8), loop: makeLoop("pulse", 0.4, 0.3) },
  { id: "handwritten", name: "Escrito à mão", group: "Apresentação", content: "feito com carinho",
    style: { font: "Caveat", size: 9, weight: 700, shadow: 0.1 }, typewriter: 1.5, animOut: makeAnimation("fade", 0.5) },
  { id: "signature", name: "Assinatura", group: "Apresentação", content: "Seu Nome",
    style: { font: "Pacifico", size: 8, weight: 400, shadow: 0.15 }, animIn: makeAnimation("zoom-in", 0.7), animOut: makeAnimation("fade", 0.5) },
  { id: "retro", name: "Retrô game", group: "Apresentação", content: "PRESS START",
    style: { font: "Press Start 2P", size: 4, weight: 400, color: "#4ade80", shadow: 0, shadowOffset: 0.08, shadowColor: "#14532d" },
    typewriter: 1.2, loop: makeLoop("blink", 1.2, 1.5) },
  { id: "marker", name: "Marcador", group: "Legenda", content: "anotação rápida",
    style: { font: "Permanent Marker", size: 6, weight: 400, color: "#111111", background: "box", backgroundColor: "#ffffff", backgroundOpacity: 0.92, shadow: 0 },
    animIn: makeAnimation("pop", 0.35), placement: at(0.25) },
  { id: "caption-box", name: "Caixa escura", group: "Legenda", content: "Texto em caixa",
    style: { font: "Inter", size: 4.5, weight: 700, background: "box", backgroundColor: "#000000", backgroundOpacity: 0.65, shadow: 0 },
    animIn: makeAnimation("fade", 0.3), animOut: makeAnimation("fade", 0.3), placement: at(0.3) },
];

/** Clipe de texto pronto a partir de um modelo (campos do clipe, sem id/trilha/tempo). */
export function templateClip(template: TextTemplate) {
  const text = makeText(template.content, template.style);
  return {
    text: { ...text, style: validTextStyle(text.style), typewriter: template.typewriter ?? 0 },
    ...(template.animIn ? { animIn: template.animIn } : {}),
    ...(template.animOut ? { animOut: template.animOut } : {}),
    ...(template.loop ? { loop: template.loop } : {}),
    ...(template.placement ? { placement: template.placement } : {}),
  };
}
