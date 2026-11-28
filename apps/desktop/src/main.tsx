import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import PreviewWindow from "./components/PreviewWindow";
import { isPreviewWindow } from "./lib/previewSync";
import "./fonts.css";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isPreviewWindow() ? <PreviewWindow /> : <App />}
  </React.StrictMode>,
);