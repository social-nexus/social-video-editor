import type { Marker } from "../types";
import { roundTime } from "./time";

/** Marcadores da timeline: pontos com nome e cor para lembrar de um momento. Não aparecem no vídeo exportado. */
export const MARKER_COLORS = [
  { value: "#f87171", label: "Vermelho" }, { value: "#fb923c", label: "Laranja" }, { value: "#facc15", label: "Amarelo" },
  { value: "#4ade80", label: "Verde" }, { value: "#22d3ee", label: "Ciano" }, { value: "#c4b5fd", label: "Lilás" },
];
export const DEFAULT_MARKER_COLOR = MARKER_COLORS[4].value;
export const MAX_MARKER_NAME = 80;

export const sortMarkers = (markers: Marker[]) => [...markers].sort((a, b) => a.time - b.time);

/** Marcador que já está nesse instante (dois no mesmo ponto ficariam um em cima do outro). */
export const markerAt = (markers: Marker[], time: number) => markers.find((marker) => Math.abs(marker.time - time) < 0.03);

/** "Marcador 1", "Marcador 2"…: o primeiro número livre. */
export function nextMarkerName(markers: Marker[]) {
  const used = new Set(markers.map((marker) => marker.name));
  let number = 1;
  while (used.has(`Marcador ${number}`)) number++;
  return `Marcador ${number}`;
}

/** Marcador anterior (-1) ou seguinte (1) a um instante. */
export function neighborMarker(markers: Marker[], time: number, direction: -1 | 1): Marker | undefined {
  const sorted = sortMarkers(markers);
  return direction > 0 ? sorted.find((marker) => marker.time > time + 0.005) : sorted.reverse().find((marker) => marker.time < time - 0.005);
}

/** Marcadores de um arquivo de projeto: só os bem formados. */
export function validMarkers(value: unknown): Marker[] {
  if (!Array.isArray(value)) return [];
  return sortMarkers(value.flatMap((entry): Marker[] => {
    if (typeof entry?.time !== "number" || !Number.isFinite(entry.time) || entry.time < 0) return [];
    return [{
      id: typeof entry.id === "string" && entry.id ? entry.id : crypto.randomUUID(), time: roundTime(entry.time),
      name: typeof entry.name === "string" ? entry.name.slice(0, MAX_MARKER_NAME) : "",
      color: typeof entry.color === "string" && /^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color : DEFAULT_MARKER_COLOR,
    }];
  }));
}
