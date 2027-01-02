import { invoke } from "@tauri-apps/api/core";
import type { MediaDetails } from "./interchange";
import { FFMPEG_KEY } from "./settings";

/**
 * Vídeo de referência: o editor só mede (cortes, ritmo) e tira imagens pequenas com o ffmpeg.
 * Entender o estilo e editar com base nele é trabalho do agente de IA.
 */

/** [segundo, mudança em relação ao ritmo do vídeo (alta = corte), mudança total] */
export type FrameScore = [number, number, number];
export type Scene = { from: number; to: number; movement: "parada" | "leve" | "média" | "forte" };
/** Uma fileira de três imagens: começo, meio e fim de um pedaço da cena. */
export type Strip = { scene: number; times: [number, number, number] };

/** Trecho lido por vez, em segundos. */
export const MAX_WINDOW = 180;
/** Corte: o mesmo limite padrão do detector do ffmpeg. */
const CUT = 10;
/** Cena mais curta que isso é clarão ou tremida, não corte. */
const MIN_SCENE = 0.15;
/** Cena longa ganha uma fileira a cada tanto: textos e zooms mudam no meio dela. */
const STRIP_SECONDS = 4;
export const MAX_STRIPS = 48;

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : 0;

/** Separa as cenas pelos cortes secos. `end` = fim do trecho lido. */
export function findScenes(frames: FrameScore[], end: number): Scene[] {
  if (!frames.length) return [];
  const starts = [frames[0][0]];
  frames.forEach(([time, score], index) => {
    if (score < CUT || time - starts[starts.length - 1] < MIN_SCENE || end - time < MIN_SCENE / 2) return;
    // O corte é o pico da mudança.
    if ((frames[index + 1]?.[1] ?? 0) > score) return;
    starts.push(time);
  });
  return starts.map((from, index) => {
    const to = starts[index + 1] ?? end;
    // A mediana ignora clarões; o primeiro quadro é o do corte.
    const change = median(frames.filter(([time]) => time > from + 1e-6 && time < to - 1e-6).map((frame) => frame[2]));
    return { from: round(from, 3), to: round(to, 3), movement: change < 0.3 ? "parada" : change < 2 ? "leve" : change < 6 ? "média" : "forte" };
  });
}

/** Que imagens tirar: começo, meio e fim de cada cena (cena longa: de cada pedaço). Devolve também quantas cenas couberam. */
export function planStrips(scenes: Scene[]): { strips: Strip[]; covered: number } {
  const pieces = (scene: Scene) => Math.max(1, Math.round((scene.to - scene.from) / STRIP_SECONDS));
  // Não cabe tudo: uma fileira por cena; se ainda assim não couber, só as primeiras cenas.
  const total = scenes.reduce((sum, scene) => sum + pieces(scene), 0);
  const shown = scenes.slice(0, MAX_STRIPS), spare = MAX_STRIPS - shown.length, wanted = total - shown.length;
  const strips = shown.flatMap((scene, index) => {
    const count = total <= MAX_STRIPS ? pieces(scene) : 1 + Math.floor((pieces(scene) - 1) * Math.min(1, spare / Math.max(1, wanted)));
    const length = (scene.to - scene.from) / count;
    return Array.from({ length: count }, (_, piece): Strip => {
      const from = scene.from + piece * length, edge = Math.min(0.1, length / 5);
      return { scene: index + 1, times: [round(from + edge, 3), round(from + length / 2, 3), round(from + length - edge, 3)] };
    });
  });
  return { strips, covered: shown.length };
}

const RATIOS: [string, number][] = [["9:16", 9 / 16], ["3:4", 3 / 4], ["4:5", 4 / 5], ["1:1", 1], ["16:9", 16 / 9]];
/** Formato do editor mais parecido com o da referência. */
export const nearestRatio = (width: number, height: number) => RATIOS.reduce((best, entry) => Math.abs(Math.log(entry[1] * height / width)) < Math.abs(Math.log(best[1] * height / width)) ? entry : best)[0];

/** Ficha da referência para o agente. */
export function describeReference(details: MediaDetails, scenes: Scene[], from: number, to: number, covered: number) {
  const lengths = scenes.map((scene) => scene.to - scene.from), total = details.duration ?? to;
  return {
    duracao: round(total), formato: details.width && details.height ? nearestRatio(details.width, details.height) : null, tamanho: `${details.width}x${details.height}`, quadros_por_segundo: details.fps ? round(details.fps) : null, tem_som: details.hasAudio,
    trecho_lido: [round(from), round(to)], ...(to < total - 0.5 ? { continua: `Falta o resto do vídeo: chame de novo com inicio ${round(to)}` } : {}),
    cortes: scenes.length - 1, duracao_media_das_cenas: round(lengths.reduce((sum, value) => sum + value, 0) / lengths.length), cena_mais_curta: round(Math.min(...lengths)), cena_mais_longa: round(Math.max(...lengths)),
    ...(covered < scenes.length ? { imagens: `Só das cenas 1 a ${covered}. Para as outras, chame de novo com inicio ${scenes[covered].from}` } : {}),
    cenas: scenes.map((scene, index) => ({ cena: index + 1, de: round(scene.from), ate: round(scene.to), dura: round(scene.to - scene.from), movimento: scene.movement })),
  };
}

/** Quantas fileiras cabem numa folha, com o tamanho de cada imagem. Folhas maiores seriam encolhidas pelo agente. */
export function sheetLayout(aspect: number) {
  const SHEET = 1536, width = aspect > 1.2 ? 252 : 166, height = Math.round(width / aspect), label = 20, gap = 6;
  const columns = Math.max(1, Math.floor(SHEET / (width * 3 + gap))), rows = Math.max(1, Math.floor(SHEET / (height + label + gap)));
  return { width, height, label, gap, columns, rows, perSheet: columns * rows };
}

async function drawSheets(strips: Strip[], images: string[], aspect: number): Promise<string[]> {
  const layout = sheetLayout(aspect), sheets: string[] = [];
  for (let first = 0; first < strips.length; first += layout.perSheet) {
    const part = strips.slice(first, first + layout.perSheet);
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(part.length, layout.columns) * (layout.width * 3 + layout.gap);
    canvas.height = Math.ceil(part.length / layout.columns) * (layout.height + layout.label + layout.gap);
    const draw = canvas.getContext("2d")!;
    draw.fillStyle = "#111";
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.font = "bold 14px Inter, sans-serif";
    draw.textBaseline = "middle";
    for (const [index, strip] of part.entries()) {
      const x = index % layout.columns * (layout.width * 3 + layout.gap), y = Math.floor(index / layout.columns) * (layout.height + layout.label + layout.gap);
      draw.fillStyle = "#fff";
      draw.fillText(`cena ${strip.scene}  ·  ${strip.times.map((time) => `${round(time)}s`).join("  ·  ")}`, x + 4, y + layout.label / 2);
      for (let column = 0; column < 3; column++) {
        const data = images[(first + index) * 3 + column];
        if (!data) continue;
        const image = new Image();
        image.src = `data:image/jpeg;base64,${data}`;
        await image.decode();
        draw.drawImage(image, x + column * layout.width, y + layout.label, layout.width - 1, layout.height);
      }
    }
    sheets.push(canvas.toDataURL("image/jpeg", 0.82).split(",")[1]);
  }
  return sheets;
}

const ffmpeg = () => localStorage.getItem(FFMPEG_KEY) || "ffmpeg";

/** Mede a referência e desenha as folhas de imagens. */
export async function analyzeReference(path: string, start: number): Promise<{ info: object; sheets: string[] }> {
  const [details] = await invoke<(MediaDetails | null)[]>("media_details", { ffmpeg: ffmpeg(), paths: [path] });
  if (!details) throw new Error("Não consegui ler esse arquivo. A referência precisa ser um vídeo.");
  if (!details.hasVideo) throw new Error("Esse arquivo só tem som. A referência precisa ser um vídeo.");
  const total = details.duration ?? 0;
  if (total && start >= total) throw new Error(`O vídeo de referência acaba em ${round(total)} s.`);
  const frames = await invoke<FrameScore[]>("reference_scan", { ffmpeg: ffmpeg(), path, start, length: MAX_WINDOW });
  const last = frames[frames.length - 1][0] + 1 / (details.fps ?? 30);
  // Quase no fim (o som costuma passar um pouco da imagem): conta como lido até o fim.
  const end = total && total - last < 0.5 ? Math.max(last, total) : last;
  const scenes = findScenes(frames, end), { strips, covered } = planStrips(scenes);
  const aspect = details.width && details.height ? details.width / details.height : 1, { width, height } = sheetLayout(aspect);
  // O meio de cada cena primeiro: se o vídeo for pesado e o tempo acabar, toda cena tem ao menos uma imagem.
  const order = [1, 0, 2].flatMap((column) => strips.map((_, row) => row * 3 + column));
  const taken = await invoke<string[]>("reference_frames", { ffmpeg: ffmpeg(), path, times: order.map((index) => strips[Math.floor(index / 3)].times[index % 3]), side: Math.min(width, height) });
  const images: string[] = [];
  order.forEach((index, position) => { images[index] = taken[position]; });
  const missing = taken.filter((image) => !image).length;
  const info = { ...describeReference(details, scenes, start, end, covered), ...(missing ? { imagens_que_faltam: `${missing} (o vídeo é pesado): veja esses instantes com ver_referencia` } : {}) };
  return { info, sheets: await drawSheets(strips, images, aspect) };
}

/** Imagens maiores de alguns instantes da referência ("" = não há quadro ali). */
export const referenceFrames = (path: string, times: number[]) => invoke<string[]>("reference_frames", { ffmpeg: ffmpeg(), path, times, side: 480 });
