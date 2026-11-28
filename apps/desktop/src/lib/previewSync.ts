import type { Caption, CaptionStyle, ClipPlacement, MediaItem, TimelineClip, Track } from "../types";

/**
 * Preview numa janela separada (para outro monitor): a janela principal manda o projeto e a posição;
 * a janela do preview mostra, manda de volta as edições feitas nela e anda sozinha enquanto toca (sem som: o som sai da principal).
 */
export const PREVIEW_LABEL = "preview";
export const PREVIEW_QUERY = "view=preview";
export const EVENT_STATE = "sve-preview-state";
export const EVENT_TRANSPORT = "sve-preview-transport";
export const EVENT_READY = "sve-preview-ready";
export const EVENT_CLOSED = "sve-preview-closed";
export const EVENT_EDIT = "sve-preview-edit";

/** Edições feitas na janela do preview (a principal aplica, com desfazer). */
export type PreviewEdit =
  | { type: "select"; clipId: string | null }
  | { type: "place"; clipId: string; placement: ClipPlacement; gesture: string }
  | { type: "caption-select"; captionId: string }
  | { type: "caption-move"; captionId: string; x: number; y: number; gesture: string }
  | { type: "caption-all"; x: number; y: number };

/** Mídia sem o File (não atravessa para a outra janela). */
export type SharedMedia = Omit<MediaItem, "file">;

export type PreviewProject = {
  media: SharedMedia[];
  tracks: Track[];
  clips: TimelineClip[];
  captions: Caption[];
  captionStyle: CaptionStyle;
  ratio: string;
  projectName: string;
  selectedClipId: string | null;
  selectedCaptionId: string | null;
};

/** Posição: `at` = quando foi medida (Date.now()), para a outra janela continuar contando enquanto toca. */
export type PreviewTransport = { playhead: number; playing: boolean; at: number; end: number };

export const shareMedia = (media: MediaItem[]): SharedMedia[] => media.map(({ file: _file, ...rest }) => rest);

/** Onde o playhead está agora, a partir da última posição recebida. */
export function transportNow(transport: PreviewTransport, now = Date.now()): number {
  if (!transport.playing) return transport.playhead;
  return Math.min(transport.end, transport.playhead + Math.max(0, now - transport.at) / 1000);
}

export const isPreviewWindow = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "preview";
