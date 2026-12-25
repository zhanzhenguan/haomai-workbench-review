// 1.2.21: the page's build number is the hashed main entry script vite writes into index.html
// (e.g. "index-CdctWZVH.js"). The server reads it from dist/web/index.html at start and sends it on
// /api/ responses; an open page compares it with its own <script src> to notice that a new version is live.
export const WEB_BUILD_HEADER = "x-haomai-build";
// Vite puts this in the built HTML. Fastify replaces it before serving a page.
export const WEB_CSP_NONCE_PLACEHOLDER = "__HAOMAI_CSP_NONCE__";
const ENTRY = /^index-[A-Za-z0-9_-]+\.js$/;
/** The entry file name from a script src or path, or "" when it is not a built entry (dev server, tests). */
export function entryName(src: string): string {
  const name = src.split(/[?#]/)[0].split("/").pop() || "";
  return ENTRY.test(name) ? name : "";
}
export function webBuildFromHtml(html: string): string {
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\btype\s*=\s*["']?module\b/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const name = src ? entryName(src) : "";
    if (name) return name;
  }
  return "";
}
