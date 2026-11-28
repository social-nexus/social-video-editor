import { invoke } from "@tauri-apps/api/core";

/**
 * Fontes dos textos: as que vêm com o editor (livres, em public/fonts, declaradas em fonts.css)
 * e as instaladas no computador (lidas pelo Rust). O texto é desenhado pelo próprio editor
 * (canvas), então a exportação usa exatamente a mesma fonte do preview.
 */
export type FontGroup = "Sem serifa" | "Condensada" | "Com serifa" | "Decorativa" | "Manuscrita";

export type BundledFont = { family: string; group: FontGroup; weights: number[] };

export const BUNDLED_FONTS: BundledFont[] = [
  { family: "Inter", group: "Sem serifa", weights: [400, 600, 700, 800, 900] },
  { family: "Roboto", group: "Sem serifa", weights: [400, 500, 700, 900] },
  { family: "Montserrat", group: "Sem serifa", weights: [400, 600, 700, 800, 900] },
  { family: "Poppins", group: "Sem serifa", weights: [400, 700, 900] },
  { family: "Oswald", group: "Condensada", weights: [400, 500, 700] },
  { family: "Bebas Neue", group: "Condensada", weights: [400] },
  { family: "Anton", group: "Condensada", weights: [400] },
  { family: "Playfair Display", group: "Com serifa", weights: [400, 700, 900] },
  { family: "Righteous", group: "Decorativa", weights: [400] },
  { family: "Bangers", group: "Decorativa", weights: [400] },
  { family: "Luckiest Guy", group: "Decorativa", weights: [400] },
  { family: "Press Start 2P", group: "Decorativa", weights: [400] },
  { family: "Lobster", group: "Manuscrita", weights: [400] },
  { family: "Pacifico", group: "Manuscrita", weights: [400] },
  { family: "Dancing Script", group: "Manuscrita", weights: [400, 700] },
  { family: "Caveat", group: "Manuscrita", weights: [400, 700] },
  { family: "Permanent Marker", group: "Manuscrita", weights: [400] },
];

export const DEFAULT_FONT = "Montserrat";

/**
 * Arquivos de peso fixo das fontes do editor (as legendas saem pelo libass, que não escolhe peso
 * dentro de uma fonte variável: só essas servem para legenda).
 */
export const STATIC_FONT_FILES: Record<string, Record<number, string>> = {
  Poppins: { 400: "poppins/Poppins-Regular.ttf", 700: "poppins/Poppins-Bold.ttf", 900: "poppins/Poppins-Black.ttf" },
  "Bebas Neue": { 400: "bebasneue/BebasNeue-Regular.ttf" },
  Anton: { 400: "anton/Anton-Regular.ttf" },
  Righteous: { 400: "righteous/Righteous-Regular.ttf" },
  Bangers: { 400: "bangers/Bangers-Regular.ttf" },
  "Luckiest Guy": { 400: "luckiestguy/LuckiestGuy-Regular.ttf" },
  "Press Start 2P": { 400: "pressstart2p/PressStart2P-Regular.ttf" },
  Lobster: { 400: "lobster/Lobster-Regular.ttf" },
  Pacifico: { 400: "pacifico/Pacifico-Regular.ttf" },
  "Permanent Marker": { 400: "permanentmarker/PermanentMarker-Regular.ttf" },
};

/** Fonte do editor de peso variável (não serve para legenda). */
export const isVariableFont = (family: string) => BUNDLED_FONTS.some((font) => font.family === family) && !STATIC_FONT_FILES[family];

/** Fonte padrão das legendas (a do Windows, como antes). */
export const SEGOE = "Segoe UI";

/** Peso da legenda na fonte escolhida: forte = 700, extra forte = 900 (o mais próximo que a fonte tem). */
export function captionWeight(font: string, weight: "bold" | "black"): number {
  const want = weight === "black" ? 900 : 700;
  const files = STATIC_FONT_FILES[font];
  if (!files) return want;
  return Object.keys(files).map(Number).reduce((best, w) => Math.abs(w - want) < Math.abs(best - want) ? w : best);
}

export const isBundledFont = (family: string) => BUNDLED_FONTS.some((font) => font.family === family);

/** Pesos que a fonte tem (fonte do sistema: normal e negrito). */
export const fontWeights = (family: string) => BUNDLED_FONTS.find((font) => font.family === family)?.weights ?? [400, 700];

/** Peso disponível mais próximo do pedido. */
export function nearestWeight(family: string, weight: number) {
  return fontWeights(family).reduce((best, w) => Math.abs(w - weight) < Math.abs(best - weight) ? w : best);
}

/** Nome da fonte no CSS / canvas (entre aspas, com reserva). */
export const cssFontFamily = (family: string) => `"${family.replace(/["\\]/g, "")}", "Segoe UI", sans-serif`;

export const WEIGHT_LABELS: Record<number, string> = {
  100: "Fino", 200: "Extra leve", 300: "Leve", 400: "Normal", 500: "Médio", 600: "Seminegrito", 700: "Negrito", 800: "Extra negrito", 900: "Black",
};

let systemFonts: Promise<string[]> | null = null;

/** Fontes instaladas no computador (sem as que já vêm com o editor). Vazio fora do app. */
export function loadSystemFonts(): Promise<string[]> {
  if (!systemFonts) {
    const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    systemFonts = inTauri
      ? invoke<string[]>("list_system_fonts").then((list) => list.filter((family) => !isBundledFont(family))).catch(() => [])
      : Promise.resolve([]);
  }
  return systemFonts;
}

/** Garante a fonte carregada antes de desenhar (as do editor carregam sob demanda). */
export async function ensureFont(family: string, weight: number, italic: boolean) {
  if (typeof document === "undefined" || !document.fonts) return;
  try { await document.fonts.load(`${italic ? "italic " : ""}${weight} 40px ${cssFontFamily(family)}`); } catch { /* usa a reserva */ }
}
