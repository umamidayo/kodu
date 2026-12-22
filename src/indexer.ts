// Codebase index control: build/rebuild/clear, progress events, auto re-index on changes.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state, bus } from "./state";
import { backend } from "./providers";
import { toast, debounce } from "./ui";

export interface IndexProgress {
  root: string;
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
let listening: Promise<unknown> | undefined;
let cached: { root: string; model: string; request: Promise<IndexStatus | null> } | undefined;

function ensureListener() {
  return listening ??= listen<IndexProgress>("index-progress", ({ payload }) => {
    // Completion and errors are handled once, by the command that started the build.
    if (payload.finished || payload.root !== progress?.root) return;
    progress = payload;
    if (state.root === payload.root) bus.emit("index-progress");
  });
}

export function indexProgress() {
  return progress?.root === state.root ? progress : null;
}

export async function buildIndex(root = state.root, notify = true): Promise<void> {
  if (!root) return;
  await ensureListener();
  if (progress) return toast("An index build is already running.");
  progress = { root, done: 0, total: 0, finished: false, error: null };
  bus.emit("index-progress");
  try {
    await invoke("index_start", { root, model: state.settings["ai.indexModel"] });
    if (notify && state.root === root) toast("Codebase index ready.", "success");
  } catch (err) {
    if (state.root === root) {
      if (String(err).includes("Cancelled")) toast("Indexing cancelled.", "info");
      else toast(`Indexing failed: ${err}`, "error");
    }
    throw err;
  } finally {
    progress = null;
    if (state.root === root) invalidateIndexStatus();
  }
}

export function invalidateIndexStatus() {
  cached = undefined;
  bus.emit("index-progress");
}

// Share in-flight checks as well as completed counts, including a missing index.
export function indexStatus(root = state.root): Promise<IndexStatus | null> {
  if (!root) return Promise.resolve(null);
  const model = state.settings["ai.indexModel"];
  if (cached?.root !== root || cached.model !== model) {
    const request = invoke<IndexStatus>("index_status", { root }).catch(() => null);
    cached = { root, model, request };
  }
  return cached.request;
}

export async function clearIndex(root = state.root) {
  if (!root) return;
  await invoke("index_clear", { root });
  if (state.root === root) invalidateIndexStatus();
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

// A queued change in one project must never start a build in a different project.
const reindex = debounce((root: string, localOnly = false) => {
  if (state.root !== root) return;
  const provider = backend(state.settings["ai.indexModel"]);
  if (localOnly && provider !== "ollama") return;
  if (provider === "gateway" && (!state.settings["ai.gatewayEnabled"] || state.settings["ai.planOnly"])) return;
  if (state.settings["ai.indexEnabled"] && state.root && !progress) void buildIndex(undefined, false).catch(() => {});
}, 5000);

export function initIndexer() {
  void ensureListener();
  let model = state.settings["ai.indexModel"];
  let enabled = state.settings["ai.indexEnabled"];
  const scheduleLocal = () => {
    if (state.root && state.settings["ai.indexEnabled"] && backend(state.settings["ai.indexModel"]) === "ollama")
      reindex(state.root, true);
  };
  bus.on("workspace-ready", scheduleLocal);
  bus.on("settings", () => {
    if (enabled !== state.settings["ai.indexEnabled"] || model !== state.settings["ai.indexModel"]) scheduleLocal();
    enabled = state.settings["ai.indexEnabled"];
    if (model === state.settings["ai.indexModel"]) return;
    model = state.settings["ai.indexModel"];
    invalidateIndexStatus();
  });
  bus.on("fs-changed", change => {
    if ((change as { paths: string[] })?.paths?.length && state.settings["ai.indexEnabled"] && state.root) reindex(state.root);
  });
}
