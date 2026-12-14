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
        // The proxy only pipes the response: if the backend dies halfway, the browser's side
        // would stay open forever and the search would never leave "running"
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes, _req, res) => {
            proxyRes.on("close", () => {
              if (!proxyRes.complete) res.destroy();
            });
          });
        },
      },
      "/catalog": {
        target: backendUrl,
        changeOrigin: true,
      },
    },
  },
});
