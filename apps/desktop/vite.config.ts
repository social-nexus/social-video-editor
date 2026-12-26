import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // O worker da remoção de fundo carrega o motor da IA por import().
  worker: { format: "es" },
  optimizeDeps: { include: ["onnxruntime-web/webgpu"] },
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    hmr: process.env.TAURI_DEV_HOST ? {
      protocol: "ws",
      host: process.env.TAURI_DEV_HOST,
      port: 1421,
    } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});