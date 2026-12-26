import { describe, expect, it } from "vitest";
import type { Marker } from "../types";
import { DEFAULT_MARKER_COLOR, markerAt, neighborMarker, nextMarkerName, validMarkers } from "./markers";

const mark = (id: string, time: number, name = id): Marker => ({ id, time, name, color: "#f87171" });

describe("marcadores", () => {
  const markers = [mark("c", 9), mark("a", 1), mark("b", 4)];

  it("vai para o anterior e o seguinte, em ordem de tempo", () => {
    expect(neighborMarker(markers, 1, 1)?.id).toBe("b");
    expect(neighborMarker(markers, 4, -1)?.id).toBe("a");
    expect(neighborMarker(markers, 20, -1)?.id).toBe("c");
    expect(neighborMarker(markers, 9, 1)).toBeUndefined();
    expect(markers.map((m) => m.id)).toEqual(["c", "a", "b"]);
  });

  it("acha o que já está no ponto e usa o primeiro número livre no nome", () => {
    expect(markerAt(markers, 4.02)?.id).toBe("b");
    expect(markerAt(markers, 4.2)).toBeUndefined();
    expect(nextMarkerName([mark("a", 1, "Marcador 1"), mark("b", 2, "Marcador 3")])).toBe("Marcador 2");
  });

  it("projeto antigo ou com dados ruins não quebra", () => {
    expect(validMarkers(undefined)).toEqual([]);
    const read = validMarkers([mark("b", 5), { id: "x", time: "3" }, { time: -1 }, null, { id: "a", time: 2, color: "red; x" }]);
    expect(read).toEqual([{ id: "a", time: 2, name: "", color: DEFAULT_MARKER_COLOR }, mark("b", 5)]);
  });
});
