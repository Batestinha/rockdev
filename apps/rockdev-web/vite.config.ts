import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import {readFileSync} from 'node:fs';

export { ROCKDEV_NAVIGATION_FALLBACK_DENYLIST, ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS } from "./src/service-worker-policy.js";
export const ROCKDEV_SERVICE_WORKER_IMPORTS = [] as const;
export const ROCKDEV_OFFLINE_ASSET_GLOBS = [
  "**/*.{js,css,html,svg,woff2,wasm}", "map-assets/fonts/**/*.pbf", "map-assets/fonts/OFL.txt",
] as const;
export const ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES = 33_554_432;

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), "");
  const rockdevTarget = environment.ROCKDEV_DEV_API_PROXY_TARGET ?? "http://127.0.0.1:3300";
  const platformTarget =
    environment.ROCKDEV_DEV_PLATFORM_PROXY_TARGET ?? "http://127.0.0.1:3200";

  return {
    plugins: [
      react(),
      // Keep the app-hosted login handoff in incremental compiled-only images.
      {name:'retain-drawpile-login-handoff',apply:'build',generateBundle(){
        for(const name of ['index.html','handoff.js','style.css'])this.emitFile({type:'asset',
          fileName:`drawpile-auth/${name}`,source:readFileSync(new URL(`../../vendor/drawpile/release/drawpile-auth/${name}`,import.meta.url))});
      }},
      VitePWA({
        strategies: "injectManifest",
        srcDir: "src",
        filename: "sw.ts",
        registerType: "prompt",
        injectRegister: false,
        includeAssets: [
          "icons/rockdev.svg",
          "icons/rockdev-180.png",
          "icons/rockdev-192.png",
          "icons/rockdev-512.png",
        ],
        manifest: {
          id: "/",
          name: "RockDev",
          short_name: "RockDev",
          description: "Topo & Maré rock-development workspace",
          start_url: "/",
          scope: "/",
          display: "standalone",
          background_color: "#f5f5f0",
          theme_color: "#143f31",
          orientation: "any",
          categories: ["productivity", "navigation"],
          icons: [
            { src: "/icons/rockdev-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "/icons/rockdev-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
            { src: "/icons/rockdev-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
        injectManifest: {
          globPatterns: [...ROCKDEV_OFFLINE_ASSET_GLOBS],
          globIgnores: ['drawpile-auth/**'],
          maximumFileSizeToCacheInBytes: ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES,
        },
      }),
    ],
    server: {
      host: "127.0.0.1",
      allowedHosts: ["rockdev.localhost"],
      proxy: {
        "/platform-api": {
          target: platformTarget,
          changeOrigin: false,
          rewrite: (path) => path.replace(/^\/platform-api/u, ""),
        },
        "/api": {
          target: rockdevTarget,
          changeOrigin: false,
          rewrite: (path) => path.replace(/^\/api/u, ""),
        },
      },
    },
  };
});
