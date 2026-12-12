import react from "@vitejs/plugin-react";
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from "vite";

import editorPackage from "./package.json" with { type: "json" };

const host = process.env.TAURI_DEV_HOST;
const editorBase = process.env.ZERITH_EDITOR_BASE;
const editorOutDirectory = process.env.ZERITH_EDITOR_OUT_DIR;
const playerVersion = (JSON.parse(readFileSync(new URL('../player/package.json', import.meta.url), 'utf8')) as { version: string }).version;

// https://vite.dev/config/
export default defineConfig(() => ({
  ...(editorBase ? { base: editorBase } : {}),
  build: {
    chunkSizeWarningLimit: 900,
    ...(editorOutDirectory ? { emptyOutDir: true, outDir: editorOutDirectory } : {}),
    rollupOptions: {
      output: {
        manualChunks(id) {
          const id_ = String(id);
          if (!id_.includes('node_modules')) return;

          if (id_.includes('monaco-editor') || id_.includes('@monaco-editor')) {
            return 'vendor-monaco';
          }

          if (id_.includes('flexlayout-react')) {
            return 'vendor-flexlayout';
          }

          if (id_.includes('react-dom') || id_.includes('react')) {
            return 'vendor-react';
          }

          if (id_.includes('pixi.js') || id_.includes('@pixi')) {
            return 'vendor-pixi';
          }

          if (id_.includes('lucide-react')) {
            return 'vendor-icons';
          }
        }
      }
    }
  },
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  clearScreen: false,
  define: {
    __ZERITH_EDITOR_VERSION__: JSON.stringify(editorPackage.version),
    __ZERITH_PLAYER_VERSION__: JSON.stringify(playerVersion),
  },

  plugins: [
    react(),
    {
      buildStart() {
        const template = fileURLToPath(new URL('../player/dist/', import.meta.url));
        if (!existsSync(`${template}/index.html`) || !existsSync(`${template}/assets`) || !readdirSync(`${template}/assets`).some((name) => name.endsWith('.js'))) {
          throw new Error('Player export template is missing. Run npm run build --workspace=@zeffuro/zerith-player before building the editor.');
        }
      },
      name: 'zerith-player-template',
    },
  ],
  server: {
    hmr: host
      ? {
          host,
          port: 1421,
          protocol: "ws",
        }
      : undefined,
    host: host || false,
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
