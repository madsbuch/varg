import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** The app's version and build, shown at the foot of Skipan (Spec: dial.SEC-10). */
const pkg: unknown = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const version = typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string" ? pkg.version : "unknown";
function build(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],
  define: {
    __VARG_VERSION__: JSON.stringify(version),
    __VARG_BUILD__: JSON.stringify(build()),
    // When this build was made (Skipan → Diagnostics, Spec: DIA-4).
    __VARG_BUILT_AT__: JSON.stringify(new Date().toISOString()),
  },
  // The beat worker (src/lib/beat-worker.ts) loads the ONNX runtime with
  // dynamic imports, which only module workers can split.
  worker: { format: "es" as const },

  // Vite options tailored for Tauri development.
  // https://v2.tauri.app/start/frontend/vite/
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Tell Vite to ignore watching `src-tauri`.
      ignored: ["**/src-tauri/**"],
    },
  },
}));
