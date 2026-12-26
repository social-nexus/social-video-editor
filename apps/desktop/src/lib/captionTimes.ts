import type { Caption } from "../types";
import { captionWords } from "./captionWords";

/** Tempo medido de cada palavra (Caption.words): manter certo quando a legenda muda. */

const round = (value: number) => Math.round(value * 1000) / 1000;
const plain = (text: string) => text.toLocaleLowerCase("pt-BR").replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Novos começos depois de corrigir o texto: palavras iguais ficam no lugar; as trocadas usam o tempo das que saíram,
 * e o que sobra é repartido pelo tamanho das palavras.
 */
function realign(caption: Caption, text: string): number[] {
  const before = captionWords(caption), after = captionWords({ ...caption, text, words: undefined });
  const a = before.map((word) => plain(word.text)), b = after.map((word) => plain(word.text));
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const starts: number[] = [];
  const fill = (fromA: number, toA: number, fromB: number, toB: number) => {
    if (fromB >= toB) return;
    if (toA - fromA === toB - fromB) { for (let k = 0; k < toB - fromB; k++) starts.push(before[fromA + k].start); return; }
    const last = before[fromA - 1];
    // Palavra a mais sem lugar próprio: divide o tempo com a de antes.
    const start = fromA < toA ? before[fromA].start : last ? (last.start + last.end) / 2 : caption.start;
    const end = before[toA]?.start ?? caption.end;
    const text = after.slice(fromB, toB).map((word) => word.text).join(" ");
    for (const word of captionWords({ start, end: Math.max(start, end), text })) starts.push(word.start);
  };
  let i = 0, j = 0, fromA = 0, fromB = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { fill(fromA, i, fromB, j); starts.push(before[i].start); fromA = ++i; fromB = ++j; }
    else if (common[i + 1][j] >= common[i][j + 1]) i++; else j++;
  }
  fill(fromA, a.length, fromB, b.length);
  // Nunca anda para trás (ex.: palavra nova antes da primeira).
  for (let k = 1; k < starts.length; k++) starts[k] = Math.max(starts[k], starts[k - 1]);
  return starts.map((start) => round(start - caption.start));
}

/** A legenda com texto ou tempos novos, com as palavras ainda no lugar da fala. */
export function retimeCaption(before: Caption, next: Caption): Caption {
  if (!before.words) return next;
  let words = next.text === before.text ? before.words : realign(before, next.text);
  const moved = next.start - before.start;
  // Mover leva as palavras junto; puxar só o começo não muda a hora em que elas são faladas.
  if (moved && Math.abs(next.end - before.end - moved) > 0.0015) words = words.map((at) => round(Math.max(0, at - moved)));
  return { ...next, words };
}

/** Lista salva no projeto: só vale se for crescente e tiver números de verdade. */
export function validWordTimes(value: unknown): { words?: number[] } {
  if (!Array.isArray(value) || !value.length) return {};
  return value.every((at, index) => typeof at === "number" && Number.isFinite(at) && at >= 0 && (!index || at >= value[index - 1])) ? { words: value } : {};
}
