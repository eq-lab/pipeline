import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";
import runtimeEnv from "vite-plugin-runtime-env";
import path from "path";

process.env.TZ = "UTC";

export default defineConfig({
  envDir: path.resolve(__dirname, "../.."),
  plugins: [
    TanStackRouterVite(),
    react(),
    tailwindcss(),
    runtimeEnv({ variableName: "window.__ENV__", injectHtml: false }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": process.env.API_PROXY_TARGET ?? "http://localhost:3000",
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    env: { VITE_EVM_ENABLED: "true", VITE_EVM_CHAIN_ID: "560048" },
    setupFiles: ["./src/test-setup.ts"],
    server: {
      deps: {
        // @stellar/freighter-api ships a CJS-only UMD bundle.
        // @creit.tech/stellar-wallets-kit's freighter module imports named
        // exports from it which Node.js ESM cannot resolve from CJS.
        // Inlining them through Vite's transform pipeline converts the CJS
        // bundle to ESM with named-export compatibility. Mirrors
        // packages/frontend/vite.config.ts — needed here now that the
        // network switcher (issue #1032) exercises the real
        // `@pipeline/wallet-connect` barrel (not fully mocked) in tests.
        inline: ["@stellar/freighter-api", "@creit.tech/stellar-wallets-kit"],
      },
    },
  },
});
