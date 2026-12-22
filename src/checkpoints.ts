// Checkpoints: per-turn file snapshots so any agent turn can be rolled back.
// The originals live on disk (<configDir>/checkpoints/<rootHash>/<chatId>.json);
// localStorage would overflow long before fitting them.
import { fs, join } from "./api";
import { invoke } from "@tauri-apps/api/core";
import { state } from "./state";

export interface CheckpointFile {
  path: string; // absolute
  original: string | null; // null = the agent created the file
  /** null = a known deletion. Zero is the legacy placeholder for an unfinished edit. */
  writtenHash: number | null;
}

export interface ChatCheckpoints {
  /** user message id → files touched from that turn onward */
  [msgId: string]: CheckpointFile[];
}

const enc = new TextEncoder();

/** FNV-1a hash; small and dependency-free, fine for change detection. */
export function contentHash(text: string): number {
  let h = 0x811c9dc5;
  for (const b of enc.encode(text)) {
    h ^= b;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Windows-safe folder name for the workspace root. */
export function rootHash(root: string): string {
  return contentHash(root.toLowerCase()).toString(36);
}

async function chatFile(chatId: string, root: string): Promise<string> {
  const dir = join(await fs.configDir(), "checkpoints", rootHash(root));
  return join(dir, `${chatId}.json`);
}

// Parallel tool hooks must never let an older snapshot finish writing over a newer one.
const writes = new Map<string, Promise<void>>();

export async function loadCheckpoints(chatId: string, root = state.root): Promise<ChatCheckpoints> {
  if (!root) return {};
  await writes.get(join(root, chatId));
  const file = await chatFile(chatId, root);
  if (!await fs.exists(file)) return {};
  // An unreadable existing checkpoint is not an empty checkpoint. Preserve it.
  const data = JSON.parse(await fs.readFile(file));
  const valid = (value: unknown) => Array.isArray(value) && value.every(f =>
    f && typeof f.path === "string" && (f.original === null || typeof f.original === "string") &&
    (f.writtenHash === null || Number.isInteger(f.writtenHash)));
  if (!data || typeof data !== "object" || Array.isArray(data) || !Object.values(data).every(valid))
    throw new Error("Invalid checkpoint data");
  return data;
}

export async function saveCheckpoints(chatId: string, data: ChatCheckpoints, root = state.root) {
  if (!root) throw new Error("No workspace for this checkpoint");
  const key = join(root, chatId);
  const pending = writes.get(key);
  const write = (async () => {
    await pending?.catch(() => {});
    const file = await chatFile(chatId, root);
    const json = JSON.stringify(data);
    // Match the text reader in fs.rs. Never replace a readable checkpoint with an unreadable one.
    if (enc.encode(json).length > 20 * 1024 * 1024) throw new Error("Checkpoint exceeds 20 MB. Start a new chat for further edits.");
    await fs.writeFile(file, json);
  })();
  writes.set(key, write);
  try { await write; }
  finally { if (writes.get(key) === write) writes.delete(key); }
}

export async function deleteCheckpoints(chatId: string, root = state.root) {
  if (!root) return;
  await writes.get(join(root, chatId))?.catch(() => {});
  const file = await chatFile(chatId, root);
  await fs.remove(file).catch(() => {});
}

/** Records a file touch in the checkpoint of the given turn. */
export function recordTouch(data: ChatCheckpoints, msgId: string, path: string, original: string | null, written?: string | null) {
  const list = (data[msgId] ??= []);
  const existing = list.find((f) => f.path.toLowerCase() === path.toLowerCase());
  const writtenHash = written === undefined ? 0 : written === null ? null : contentHash(written);
  if (existing) existing.writtenHash = writtenHash;
  else list.push({ path, original, writtenHash });
}

export interface RestorePlan {
  files: (CheckpointFile & { current: string | null })[];
  /** Conflicting edits after the last write or between included turns. */
  userEdited: string[];
}

export function readCheckpointFile(path: string, root = state.root) {
  if (!root) throw new Error("No workspace for this checkpoint");
  return invoke<string | null>("read_checkpoint_file", { root, path });
}

/** Preserve each file's earliest original and compare against the most recent write. */
export async function planRestore(data: ChatCheckpoints, msgId: string): Promise<RestorePlan> {
  const ids = Object.keys(data);
  const start = ids.indexOf(msgId);
  if (start < 0) return { files: [], userEdited: [] };
  const map = new Map<string, CheckpointFile>();
  const conflicts = new Set<string>();
  for (const id of ids.slice(start)) {
    for (const f of data[id]) {
      const key = f.path.toLowerCase();
      const earlier = map.get(key);
      if (!earlier) map.set(key, { ...f });
      else {
        if (earlier.writtenHash !== (f.original === null ? null : contentHash(f.original))) conflicts.add(earlier.path);
        earlier.writtenHash = f.writtenHash;
      }
    }
  }
  const files: RestorePlan["files"] = [];
  for (const f of map.values()) {
    const current = await readCheckpointFile(f.path);
    if (current === f.original) conflicts.delete(f.path);
    else if (f.writtenHash === 0 || f.writtenHash !== (current === null ? null : contentHash(current)))
      conflicts.add(f.path);
    files.push({ ...f, current });
  }
  return { files, userEdited: [...conflicts] };
}

/** Recheck after confirmation. A partial failure can be retried without rewriting completed files. */
export async function applyRestore(plan: RestorePlan, check: (path: string) => void, restore: (file: CheckpointFile) => Promise<void>) {
  for (const f of plan.files) check(f.path);
  for (const f of plan.files) {
    try {
      const current = await readCheckpointFile(f.path);
      check(f.path);
      if (current === f.original) continue;
      if (current !== f.current) throw new Error("File changed during review. Review the restore again.");
      await restore(f);
    } catch (e) {
      throw new Error(f.path + " — " + String(e));
    }
  }
}
