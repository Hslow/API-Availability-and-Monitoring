import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// dev server proxy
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
