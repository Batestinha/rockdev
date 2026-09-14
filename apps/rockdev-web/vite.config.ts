import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export const ROCKDEV_NAVIGATION_FALLBACK_DENYLIST = [
  /^\/api\//u,
  /^\/platform-api\//u,
  /^\/internal\//u,
  /^\/maps\//u,
];

// These credential and acquisition boundaries must bypass every service-worker
// cache, including future runtime caching rules added for offline UX.
export const ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS = [
  /^\/platform-api\/v1\/applications\/rockdev\/provider-credentials\/dgt-cdd(?:[/?]|$)/u,
  /^\/api\/v1\/rockdev\/dgt-acquisition(?:[/?]|$)/u,
];

export const ROCKDEV_SERVICE_WORKER_IMPORTS = [
  "/rockdev-sw-overlay-recovery-2.js",
] as const;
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
      VitePWA({
        registerType: "autoUpdate",
        injectRegister: "auto",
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
          description: "Topo & Maré offline rock-development workspace",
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
        workbox: {
          cleanupOutdatedCaches: true,
          importScripts: [...ROCKDEV_SERVICE_WORKER_IMPORTS],
          navigateFallback: "/index.html",
          navigateFallbackDenylist: ROCKDEV_NAVIGATION_FALLBACK_DENYLIST,
          globPatterns: [...ROCKDEV_OFFLINE_ASSET_GLOBS],
          maximumFileSizeToCacheInBytes: ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES,
          runtimeCaching: ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS.map((urlPattern) => ({
            urlPattern,
            handler: "NetworkOnly" as const,
          })),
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
