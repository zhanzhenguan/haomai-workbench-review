import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { ManualChunkMeta } from "rollup";
import { WEB_CSP_NONCE_PLACEHOLDER } from "./src/shared/web-build";

// 11-09: how the page code is cut into files, so a release only changes the files it touched:
// - "react" and "motion": libraries that rarely change;
// - "core": everything the first screen needs (login, door, api, shared helpers), without any page;
// - the entry: only main.tsx, the one file that knows every page's file name and so changes every release;
// - one file per page (and shared bits between pages), fetched when needed (lazy-page.tsx).
// Pages never import the entry, so a release that changes one page leaves the other pages' file names alone.
function vendorChunk(id: string) {
  const match = /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id);
  if (!match) return undefined;
  const name = match[1].replace(/\\/g, "/");
  if (name === "react" || name === "react-dom" || name === "scheduler") return "react";
  if (name === "framer-motion" || name === "motion-dom" || name === "motion-utils") return "motion";
  return undefined;
}

function chunkFor(id: string, meta: ManualChunkMeta) {
  const vendor = vendorChunk(id);
  if (vendor) return vendor;
  const info = meta.getModuleInfo(id);
  // The real entry is index.html; what it loads directly (main.tsx) stays in the entry file.
  if (!info || info.isEntry || info.importers.some((importer) => meta.getModuleInfo(importer)?.isEntry)) return undefined;
  // Rollup's own helpers are shared with the libraries above; leave them to Rollup.
  if (id.startsWith("\0") && !id.includes("vite/")) return undefined;
  let result = reached.get(id);
  if (result === undefined) reached.set(id, result = fromEntry(id, meta, new Set()));
  return result ? "core" : undefined;
}

// Reached from the entry through static imports only (a dynamic import starts a page file of its own).
// Only a "yes" is remembered mid-search; a "no" is final only for the module the search started from.
const reached = new Map<string, boolean>();
function fromEntry(id: string, meta: ManualChunkMeta, seen: Set<string>): boolean {
  if (reached.get(id) === true) return true;
  if (seen.has(id)) return false;
  seen.add(id);
  const info = meta.getModuleInfo(id);
  const result = !!info && (info.isEntry || info.importers.some((importer) => fromEntry(importer, meta, seen)));
  if (result) reached.set(id, true);
  return result;
}

export default defineConfig({
  plugins: [react(), { name: "haomai-chunks", buildStart() { reached.clear(); } }],
  root: "src/web",
  html: { cspNonce: WEB_CSP_NONCE_PLACEHOLDER },
  build: {
    outDir: "../../dist/web",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    // Pages load on first use, but all page styles stay in one file in today's order (styles.ts), so nothing looks different.
    cssCodeSplit: false,
    rollupOptions: { output: { manualChunks: chunkFor } },
  },
  server: { proxy: { "/api/": "http://localhost:8090" } },
});
