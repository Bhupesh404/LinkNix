import { expectedFiles } from "./integrity-data.js";

export const integrityMessage = "LinkNix files changed. Sign-in paused. Reload a trusted release.";

// This local check detects changes to the listed extension files. An unpacked
// extension cannot resist somebody who can also edit this verifier and its table.
export async function verifyIntegrity(expected = expectedFiles) {
  if (expected === null) return true; // explicit editable-source mode
  try {
    if (!expected || typeof expected !== "object" || !Object.keys(expected).length) return false;
    const results = await Promise.all(Object.entries(expected).map(async ([file, digest]) => {
      if (!/^[a-zA-Z0-9_.\/-]+$/.test(file) || file.startsWith("/") || file.split("/").includes("..") ||
          !/^[0-9a-f]{64}$/.test(digest)) return false;
      const response = await fetch(chrome.runtime.getURL(file), {cache:"no-store", credentials:"omit", signal:AbortSignal.timeout(3000)});
      if (!response.ok) return false;
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer()));
      return Array.from(hash, byte=>byte.toString(16).padStart(2,"0")).join("") === digest;
    }));
    return results.every(Boolean);
  } catch { return false; }
}
