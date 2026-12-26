import { z } from "zod";

// Configure Zod before shared schemas are constructed in the browser. Its JIT
// capability probe uses new Function and triggers CSP even when the error is caught.
if (typeof window !== "undefined") z.config({ jitless: true });

export { z };
