// Codebase index control: build/rebuild/clear, progress events, auto re-index on changes.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state, bus } from "./state";
import { backend } from "./providers";
import { toast, debounce } from "./ui";

export interface IndexProgress {
  done: number;
  total: number;
  finished: boolean;
  error: string | null;
}

export interface IndexStatus {
  chunks: number;
  files: number;
  model: string;
  building: boolean;
}

let progress: IndexProgress | null = null;
let listening = false;

async function ensureListener() {
  if (listening) return;
  listening = true;
  await listen<IndexProgress>("index-progress", (e) => {
    progress = e.payload as IndexProgress;
    if (e.payload.finished) {
      if (e.payload.error) toast(`Indexing failed: ${e.payload.error}`, "error");
      else toast("Codebase index ready.", "success", 3000);
    }
    bus.emit("index-progress");
  });
}

export function indexProgress() {
  return progress;
}

export async function buildIndex(root = state.root, notify = true): Promise<void> {
  if (!root) return;
  await ensureListener();
  progress = { done: 0, total: 0, finished: false, error: null };
  bus.emit("index-progress");
  try {
    await invoke("index_start", { root, model: state.settings["ai.indexModel"] });
    if (notify) toast("Codebase index ready.", "success");
  } catch (err) {
    if (String(err).includes("Cancelled")) toast("Indexing cancelled.", "info");
    else if (notify) toast(`Indexing failed: ${err}`, "error");
    throw err;
  } finally {
    progress = null;
    bus.emit("index-progress");
  }
}

export async function indexStatus(root = state.root): Promise<IndexStatus | null> {
  if (!root) return null;
  try {
    return await invoke<IndexStatus>("index_status", { root });
  } catch {
    return null;
  }
}

export async function clearIndex(root = state.root) {
  if (!root) return;
  await invoke("index_clear", { root });
  bus.emit("index-progress");
}

export function cancelIndex() {
  void invoke("index_cancel").catch(() => {});
}

export async function searchIndex(query: string, k = 8): Promise<{ path: string; start: number; end: number; score: number; text: string }[] | null> {
  if (!state.root) return null;
  try {
    return await invoke("index_search", { root: state.root, query, k });
  } catch {
    return null;
  }
}

// Re-index changed files when the feature is on (debounced; full rebuild keeps the logic simple).
const reindex = debounce(() => {
  if (backend(state.settings["ai.indexModel"]) === "gateway" && !state.settings["ai.gatewayEnabled"]) return;
  if (state.settings["ai.indexEnabled"] && state.root && !progress) void buildIndex(undefined, false).catch(() => {});
}, 5000);

export function initIndexer() {
  void ensureListener();
  bus.on("fs-changed", change => {
    if ((change as { paths: string[] })?.paths?.length && state.settings["ai.indexEnabled"]) reindex();
  });
}
