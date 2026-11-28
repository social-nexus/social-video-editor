import type { ClipText } from "../types";
import { cssFontFamily } from "./fonts";
import { displayedText } from "./text";

/**
 * Desenho dos textos num canvas do tamanho do quadro (W×H), com o texto centralizado.
 * O preview e a exportação usam esta mesma função: a camada do texto é como uma imagem
 * transparente do tamanho do quadro, então posição, animações e transições funcionam igual.
 */
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export type TextLayout = {
  lines: string[];
  fontPx: number;
  lineHeight: number;
  /** Largura de cada linha (px). */
  widths: number[];
  /** Caixa do texto (sem fundo nem contorno), px a partir do centro do quadro. */
  block: { w: number; h: number };
  /** Caixa total ocupada (fundo, contorno e sombra), em px. */
  box: { w: number; h: number };
  pad: { x: number; y: number };
  ascent: number;
  descent: number;
};

const fontString = (text: ClipText, px: number) =>
  `${text.style.italic ? "italic " : ""}${text.style.weight} ${px.toFixed(2)}px ${cssFontFamily(text.style.font)}`;

function applyFont(ctx: Ctx, text: ClipText, px: number) {
  ctx.font = fontString(text, px);
  if ("letterSpacing" in ctx) (ctx as any).letterSpacing = `${(text.style.letterSpacing * px).toFixed(2)}px`;
}

/** Quebra as linhas longas (mais largas que `max`) entre palavras. */
function wrap(ctx: Ctx, line: string, max: number): string[] {
  if (!line || ctx.measureText(line).width <= max) return [line];
  const words = line.split(/(\s+)/);
  const out: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current + word;
    if (current.trim() && ctx.measureText(next.trimEnd()).width > max) {
      out.push(current.trimEnd());
      current = word.trimStart();
    } else current = next;
  }
  if (current) out.push(current.trimEnd());
  return out;
}

/** Medidas do texto num quadro W×H, aumentado `scale` vezes (o tamanho da letra multiplica). */
export function layoutText(ctx: Ctx, text: ClipText, width: number, height: number, scale = 1): TextLayout {
  const style = text.style;
  // As quebras automáticas são decididas no tamanho normal (aumentar não muda as linhas).
  const basePx = style.size / 100 * height;
  applyFont(ctx, text, basePx);
  const lines = displayedText(text).split("\n").flatMap((line) => wrap(ctx, line, width * 0.9));
  const fontPx = basePx * scale;
  applyFont(ctx, text, fontPx);
  const widths = lines.map((line) => ctx.measureText(line).width);
  const metrics = ctx.measureText("Hg");
  const ascent = metrics.fontBoundingBoxAscent || fontPx * 0.8;
  const descent = metrics.fontBoundingBoxDescent || fontPx * 0.2;
  const lineHeight = style.lineHeight * fontPx;
  const block = { w: Math.max(0, ...widths), h: lines.length * lineHeight };
  const pad = style.background === "none" ? { x: 0, y: 0 }
    : style.background === "pill" ? { x: fontPx * 0.6, y: fontPx * 0.25 } : { x: fontPx * 0.35, y: fontPx * 0.18 };
  const glow = style.shadow > 0 ? style.shadow * fontPx + style.shadowOffset * fontPx : 0;
  const edge = Math.max(style.outline * fontPx, glow);
  const boxW = style.background === "bar" ? width : block.w + 2 * pad.x;
  return { lines, fontPx, lineHeight, widths, block, box: { w: boxW + 2 * edge, h: block.h + 2 * pad.y + 2 * edge }, pad, ascent, descent };
}

const rgba = (hex: string, alpha: number) => {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
};

function roundedRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Desenha o texto (só as primeiras `chars` letras, para a máquina de escrever) num canvas W×H limpo.
 * `scale` aumenta o texto em volta do centro do quadro (fica nítido, em vez de esticar a imagem).
 */
export function drawText(ctx: Ctx, text: ClipText, width: number, height: number, options: { scale?: number; chars?: number } = {}) {
  const scale = options.scale ?? 1;
  const style = text.style;
  ctx.clearRect(0, 0, width, height);
  const layout = layoutText(ctx, text, width, height, scale);
  const { lines, widths, fontPx, lineHeight, block, pad } = layout;
  const cx = width / 2, cy = height / 2;
  const top = cy - block.h / 2;
  const left = cx - block.w / 2;

  if (style.background !== "none" && style.backgroundOpacity > 0 && lines.some((line) => line.trim())) {
    ctx.fillStyle = rgba(style.backgroundColor, style.backgroundOpacity);
    const w = style.background === "bar" ? width : block.w + 2 * pad.x;
    const x = style.background === "bar" ? 0 : left - pad.x;
    const radius = style.background === "pill" ? (block.h + 2 * pad.y) / 2 : style.background === "box" ? fontPx * 0.12 : 0;
    roundedRect(ctx, x, top - pad.y, w, block.h + 2 * pad.y, radius);
    ctx.fill();
  }

  applyFont(ctx, text, fontPx);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  const fill = style.gradient
    ? (() => { const g = ctx.createLinearGradient(0, top, 0, top + block.h); g.addColorStop(0, style.color); g.addColorStop(1, style.gradient); return g; })()
    : style.color;

  let remaining = options.chars ?? Infinity;
  const visible = lines.map((line) => {
    const letters = Array.from(line);
    const shown = letters.slice(0, Math.max(0, Math.min(letters.length, remaining))).join("");
    remaining -= letters.length;
    return shown;
  });

  const baselineOf = (index: number) => top + lineHeight * (index + 0.5) + (layout.ascent - layout.descent) / 2;
  const xOf = (index: number) => style.align === "left" ? left : style.align === "right" ? left + block.w - widths[index] : cx - widths[index] / 2;

  const pass = (draw: (line: string, x: number, y: number) => void) =>
    visible.forEach((line, index) => { if (line) draw(line, xOf(index), baselineOf(index)); });

  const setShadow = (on: boolean) => {
    ctx.shadowColor = on ? style.shadowColor : "transparent";
    ctx.shadowBlur = on ? style.shadow * fontPx : 0;
    ctx.shadowOffsetX = on ? style.shadowOffset * fontPx : 0;
    ctx.shadowOffsetY = on ? style.shadowOffset * fontPx : 0;
  };
  const hasShadow = style.shadow > 0 || style.shadowOffset > 0;
  if (style.outline > 0) {
    // Contorno por fora das letras: traço com o dobro da largura, por baixo do preenchimento.
    setShadow(hasShadow);
    ctx.strokeStyle = style.outlineColor;
    ctx.lineWidth = 2 * style.outline * fontPx;
    pass((line, x, y) => ctx.strokeText(line, x, y));
    setShadow(false);
  } else setShadow(hasShadow);
  ctx.fillStyle = fill;
  pass((line, x, y) => ctx.fillText(line, x, y));
  setShadow(false);
  return layout;
}

let measureCtx: Ctx | null = null;
function scratch(): Ctx | null {
  if (measureCtx) return measureCtx;
  if (typeof OffscreenCanvas !== "undefined") measureCtx = new OffscreenCanvas(4, 4).getContext("2d");
  else if (typeof document !== "undefined") measureCtx = document.createElement("canvas").getContext("2d");
  return measureCtx;
}

/** Parte do quadro que o texto ocupa (fração da largura e da altura), para as alças do preview. */
export function textBoxFraction(text: ClipText, width: number, height: number): { w: number; h: number } {
  const ctx = scratch();
  if (!ctx || !width || !height) return { w: 0.5, h: 0.1 };
  const { box } = layoutText(ctx, text, width, height, 1);
  return { w: Math.min(1, Math.max(0.02, box.w / width)), h: Math.min(1, Math.max(0.02, box.h / height)) };
}

/** Aumento que dá para desenhar direto no texto (nítido) sem cortar nas bordas do quadro. */
export function bakedScale(text: ClipText, scale: number, width: number, height: number): number {
  if (scale <= 1) return scale;
  const size = textBoxFraction(text, width, height);
  return size.w * scale <= 1 && size.h * scale <= 1 ? scale : 1;
}
