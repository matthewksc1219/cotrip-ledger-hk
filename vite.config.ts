import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// base "./" so the build works from a GitHub Pages project sub-path
// (https://<user>.github.io/cotrip-ledger-hk/) as well as any static host.
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
});
