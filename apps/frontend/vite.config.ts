import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The backend the dev server proxies to. Override it to run several copies side by side (e.g. agents in worktrees).
const backendUrl = process.env.BACKEND_URL ?? "http://localhost:3001";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/searches": {
        target: backendUrl,
        changeOrigin: true,
      },
      "/catalog": {
        target: backendUrl,
        changeOrigin: true,
      },
    },
  },
});
