import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import PreviewWindow from "./components/PreviewWindow";
import { isPreviewWindow } from "./lib/previewSync";
import CropWindow, { isCropWindow } from "./components/CropWindow";
import "./fonts.css";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isPreviewWindow() ? <PreviewWindow /> : isCropWindow() ? <CropWindow /> : <App />}
  </React.StrictMode>,
);