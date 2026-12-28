import { setNonce } from "get-nonce";

// Read the nonce property. Chromium hides it from getAttribute and CSS selectors.
export const webStyleNonce = globalThis.document
  ?.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce || undefined;

// Radix Dialog uses this for styles that lock scrolling while a dialog is open.
if (webStyleNonce) setNonce(webStyleNonce);
