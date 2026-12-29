import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT_FORMS = [...new Set([REPO_ROOT, pathToFileURL(REPO_ROOT).pathname])].sort((a, b) => b.length - a.length);

export function canonicalizeRepoRoot(text) {
  let result = text;
  for (const root of ROOT_FORMS) result = result.split(root).join("<REPO>");
  return result;
}

export function normalizeReport(text) {
  const replacedRoots = text.replace(
    /(^|[\s"'`(=:])\/[^\n"'`]*?\/(?:rope-s3-e4|s2-experiment)-[A-Za-z0-9]+/g,
    "$1<ROOT>",
  );
  return canonicalizeRepoRoot(replacedRoots)
    .replace(/\b[0-9a-f]{64}\b/g, "<HASH>")
    .replace(/\b[0-9a-f]{40}\b/g, "<HASH>")
    .replace(/(intent_old_ref=)[0-9a-f]{8}\b/g, "$1<HASH>")
    .replace(/(config=)[0-9a-f]{12}\b/g, "$1<HASH>")
    .replace(/\r\n/g, "\n")
    .trimEnd();
}
