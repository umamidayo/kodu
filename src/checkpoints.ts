// Checkpoints: per-turn file snapshots so any agent turn can be rolled back.
// The originals live on disk (<configDir>/checkpoints/<rootHash>/<chatId>.json);
// localStorage would overflow long before fitting them.
import { fs, join } from "./api";
import { state } from "./state";

export interface CheckpointFile {
  path: string; // absolute
  original: string | null; // null = the agent created the file
  /** Hash of the content the agent last wrote, to detect later manual edits. */
  writtenHash: number;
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

async function chatFile(chatId: string): Promise<string | null> {
  if (!state.root) return null;
  const dir = join(await fs.configDir(), "checkpoints", rootHash(state.root));
  return join(dir, `${chatId}.json`);
}

export async function loadCheckpoints(chatId: string): Promise<ChatCheckpoints> {
  const file = await chatFile(chatId);
  if (!file) return {};
  try {
    return JSON.parse(await fs.readFile(file)) as ChatCheckpoints;
  } catch {
    return {};
  }
}

export async function saveCheckpoints(chatId: string, data: ChatCheckpoints) {
  const file = await chatFile(chatId);
  if (!file) return;
  await fs.createDir(join(file, "..")).catch(() => {});
  await fs.writeFile(file, JSON.stringify(data));
}

export async function deleteCheckpoints(chatId: string) {
  const file = await chatFile(chatId);
  if (!file) return;
  await fs.remove(file).catch(() => {});
}

/** Records a file touch in the checkpoint of the given turn. */
export function recordTouch(data: ChatCheckpoints, msgId: string, path: string, original: string | null, written: string) {
  const list = (data[msgId] ??= []);
  const existing = list.find((f) => f.path.toLowerCase() === path.toLowerCase());
  if (existing) existing.writtenHash = contentHash(written);
  else list.push({ path, original, writtenHash: contentHash(written) });
}

export interface RestorePlan {
  files: CheckpointFile[];
  /** Files the user edited after the agent did (current hash ≠ writtenHash). */
  userEdited: string[];
}

/**
 * Files to revert when restoring to `msgId`: every touch from that turn onward,
 * newest turn first, so the oldest recorded original wins.
 */
export async function planRestore(data: ChatCheckpoints, msgId: string): Promise<RestorePlan> {
  const ids = Object.keys(data);
  const start = ids.indexOf(msgId);
  if (start < 0) return { files: [], userEdited: [] };
  const map = new Map<string, CheckpointFile>();
  for (const id of ids.slice(start).reverse()) {
    for (const f of data[id]) if (!map.has(f.path.toLowerCase())) map.set(f.path.toLowerCase(), f);
  }
  const files = [...map.values()];
  const userEdited: string[] = [];
  for (const f of files) {
    try {
      if (await fs.exists(f.path)) {
        const cur = await fs.readFile(f.path);
        if (contentHash(cur) !== f.writtenHash) userEdited.push(f.path);
      }
    } catch { /* treat as unchanged */ }
  }
  return { files, userEdited };
}
