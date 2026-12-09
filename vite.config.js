import { defineConfig } from "vite";
import reactPlugin from "@vitejs/plugin-react";
import saveFeaturedModel from "./vite-plugins/saveFeaturedModel.js";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [reactPlugin(), saveFeaturedModel()],

  base: "/", //change to "/" for local development or to "/Abundance" for deployment
  build: {
    outDir: "dist",
    // engine.js (Kiri:Moto) uses top-level await, which needs ES2022
    target: "es2022",
  },
  server: {
    port: 4444,
    // Only pages served from this machine may read dev-server responses
    // cross-origin (Vite's default before 5.4.12 allowed any website).
    cors: {
      origin: /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/,
    },
  },

  optimizeDeps: {
    exclude: ["polygon-packer"],
  },
});
