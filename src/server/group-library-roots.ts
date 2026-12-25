import { win32 } from "node:path";

function comparisonRoot(value: string): string {
  if (!value.trim()) return "";
  let root = win32.normalize(value.trim());
  // The host treats an explicitly selected 「剪辑协作」 as the library's child.
  if (win32.basename(root) === "剪辑协作") root = win32.dirname(root);
  return root.replace(/\\+$/u, "").toLowerCase();
}

export function groupLibraryRootsOverlap(first: string, second: string): boolean {
  const a = comparisonRoot(first);
  const b = comparisonRoot(second);
  // Each group's queue is inside its effective library root.
  return !!a && !!b && (a === b || a.startsWith(b + "\\") || b.startsWith(a + "\\"));
}
