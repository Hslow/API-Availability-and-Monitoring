import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// In development the browser talks only to Vite (port 5173) and Vite forwards:
//   /api/*      -> the backend            (default http://localhost:3000)
//   /reports/*  -> the report service     (default http://localhost:5000)
// so there are never any cross-origin (CORS) problems.
//
// Override with environment variables or a file  dashboard/client/.env.local :
//   BACKEND_URL=http://localhost:3000
//   REPORT_SERVICE_URL=http://localhost:5000
//   API_KEY=...            only if the backend has API_KEY set; added to every /api call by this
//                          dev server, so it is never baked into the browser bundle.
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const backend = env.BACKEND_URL || "http://localhost:3000";
  const reports = env.REPORT_SERVICE_URL || "http://localhost:5000";
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        "/api": { target: backend, changeOrigin: true, headers: env.API_KEY ? { "X-API-Key": env.API_KEY } : undefined },
        "/reports": { target: reports, changeOrigin: true },
        "/discovery": { target: backend, changeOrigin: true },
      },
    },
    test: { environment: "node", include: ["src/**/*.test.{ts,tsx}"] },
  };
});
