/**
 * Guias do preview (ligar/desligar cada uma; ficam lembradas neste computador e valem também
 * para a janela separada do preview).
 */
export type PreviewGuides = {
  /** Grade dos terços. */
  grid: boolean;
  /** Linhas do meio da tela. */
  center: boolean;
  /** Linhas do meio do objeto selecionado + ímã nos meios e bordas dos outros objetos e da tela. */
  objects: boolean;
  /** Área segura (o que fica longe das bordas e dos botões das redes). */
  safe: boolean;
};

export const GUIDES_KEY = "sve.previewGuides";
export const DEFAULT_GUIDES: PreviewGuides = { grid: false, center: true, objects: true, safe: false };

export const GUIDE_OPTIONS: { key: keyof PreviewGuides; label: string; hint: string }[] = [
  { key: "center", label: "Meio da tela", hint: "Linhas no meio do quadro" },
  { key: "objects", label: "Meios dos objetos", hint: "Mostra o meio do objeto selecionado e gruda nos meios e bordas dos outros e da tela" },
  { key: "grid", label: "Grade (terços)", hint: "Divide o quadro em 3 × 3 para compor a cena" },
  { key: "safe", label: "Área segura", hint: "Margens de 5% e 10%: o que fica dentro não é cortado nem coberto pelos botões das redes" },
];

export function loadGuides(): PreviewGuides {
  try { return { ...DEFAULT_GUIDES, ...JSON.parse(localStorage.getItem(GUIDES_KEY) ?? "{}") }; } catch { return DEFAULT_GUIDES; }
}

export function saveGuides(guides: PreviewGuides) {
  try { localStorage.setItem(GUIDES_KEY, JSON.stringify(guides)); } catch { /* sem armazenamento */ }
}

/** Zoom do preview: 1 = caber na área; os botões andam nestes passos. */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
export const nextZoom = (zoom: number, direction: 1 | -1) =>
  direction > 0 ? ZOOM_STEPS.find((step) => step > zoom + 1e-6) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
    : [...ZOOM_STEPS].reverse().find((step) => step < zoom - 1e-6) ?? ZOOM_STEPS[0];

/** Tamanho do quadro na área do preview: cabe nela (zoom 1) e cresce/diminui com o zoom. */
export function previewSize(area: { width: number; height: number }, aspect: number, zoom: number) {
  if (!(area.width > 0 && area.height > 0 && aspect > 0)) return null;
  const fitWidth = Math.min(area.width, area.height * aspect);
  return { width: Math.round(fitWidth * zoom), height: Math.round(fitWidth / aspect * zoom) };
}
