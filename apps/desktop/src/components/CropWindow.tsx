import { useEffect, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import CropEditor, { type CropTarget } from "./CropEditor";
import type { ClipCrop } from "../types";

export const CROP_LABEL = "crop";
export const CROP_QUERY = "view=crop";
export const EVENT_CROP_OPEN = "sve-crop-open";
export const EVENT_CROP_READY = "sve-crop-ready";
export const EVENT_CROP_APPLY = "sve-crop-apply";
export type CropApply = { clipId: string; crop: ClipCrop | null };

export const isCropWindow = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "crop";

/** Janela separada do editor de corte: recebe o clipe da janela principal e devolve o corte. */
export default function CropWindow() {
  const [target, setTarget] = useState<CropTarget | null>(null);
  useEffect(() => {
    document.title = "Cortar — Social Video Editor";
    const off = listen<CropTarget>(EVENT_CROP_OPEN, (event) => {
      setTarget(event.payload);
      document.title = `Cortar: ${event.payload.name} — Social Video Editor`;
    });
    void off.then(() => emitTo("main", EVENT_CROP_READY, null));
    return () => { void off.then((f) => f()); };
  }, []);
  const close = () => void getCurrentWindow().close();
  if (!target) return <div className="crop-window crop-waiting">Abrindo o editor de corte…</div>;
  return <div className="crop-window">
    <CropEditor target={target}
      onApply={(crop) => { void emitTo("main", EVENT_CROP_APPLY, { clipId: target.clipId, crop } satisfies CropApply).then(close); }}
      onCancel={close} />
  </div>;
}
