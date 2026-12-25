import { invoke } from "@tauri-apps/api/core";
export type Draft = { content: string; savedContent: string };
const drafts = new Map<string, Draft>();
const listeners = new Set<
  (repo: string, branch: string, file: string, d: Draft) => void
>();
const key = (repo: string, branch: string, file: string) =>
  [repo, branch, file].join("\0");
export function draft(repo: string, branch: string, file: string) {
  return drafts.get(key(repo, branch, file));
}
export function hasDrafts(repo: string, branch: string) {
  return [...drafts.keys()].some((k) => k.startsWith(key(repo, branch, "")));
}
export function listenDraft(fn: Parameters<typeof listeners.add>[0]) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function publish(repo: string, branch: string, file: string, d: Draft) {
  const k = key(repo, branch, file);
  if (d.content === d.savedContent) drafts.delete(k);
  else drafts.set(k, { content: d.content, savedContent: d.savedContent });
  listeners.forEach((fn) => fn(repo, branch, file, d));
}
export async function saveDraft(
  repo: string,
  branch: string,
  file: string,
  d: Draft,
  head?: string,
) {
  await invoke("write_repo_file", {
    path: repo,
    relPath: file,
    expected: d.savedContent,
    content: d.content,
    branch: branch || null,
    head,
  });
  const latest = draft(repo, branch, file);
  publish(repo, branch, file, {
    content: latest?.content ?? d.content,
    savedContent: d.content,
  });
}
