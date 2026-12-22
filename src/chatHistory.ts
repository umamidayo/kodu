// Transcript storage is per workspace and chat. Small UI preferences remain in localStorage.
interface Conversation { id: string; messages: unknown[]; created: number; updated?: number }
interface Entry<T> { workspace: string; revision: string; chat: T }
interface History<T> { records: Entry<T>[]; unreadable: number }
type Bridge = <R>(command: string, args: Record<string, unknown>) => Promise<R>;

export function chatHistory<T extends Conversation>(invoke: Bridge, storage: Storage, warn: (msg: string) => void) {
  const versions = new Map<string, string>();
  const writing = new Map<string, Promise<void>>();
  const pending = new Map<string, { workspace: string; chat: T }>();
  const failed = new Map<string, { workspace: string; chat: T; error: unknown }>();
  const key = (workspace: string, id: string) => JSON.stringify([workspace, id]);
  const imports = new Map<string, Promise<void>>();

  async function migrate(workspace: string) {
    const name = "kodu:" + workspace;
    const raw = storage.getItem(name);
    if (raw === null) return;
    const old: T[] = JSON.parse(raw);
    if (!Array.isArray(old)) throw Error("Invalid legacy chat history");
    const now = Date.now();
    for (const [i, chat] of old.entries()) {
      const record = { workspace, chat: { ...chat, updated: chat.updated ?? now - i }, revision: crypto.randomUUID() };
      await invoke("history_save", { record, expected: null, importing: true });
    }
    // Only free browser storage after every record was durably written. Don't remove
    // data an older running window changed while the migration was in progress.
    if (storage.getItem(name) === raw) storage.removeItem(name);
  }

  function importOnce(workspace: string) {
    let job = imports.get(workspace);
    if (!job) {
      job = migrate(workspace).finally(() => imports.delete(workspace));
      imports.set(workspace, job);
    }
    return job;
  }

  async function migrateOthers() {
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const name of keys) {
      if (!name?.startsWith("kodu:chats:")) continue;
      try { await importOnce(name.slice(5)); }
      catch (err) { warn("An older chat history could not be imported. The original was kept. " + String(err)); }
    }
  }

  async function load(workspace: string) {
    await Promise.all(writing.values());
    const chats = new Map<string, T>();
    try { await importOnce(workspace); }
    catch (err) {
      warn("Chat migration incomplete. The original was kept. " + String(err));
      // A disk-full error must not hide the chats still waiting for migration.
      try {
        const legacy = JSON.parse(storage.getItem("kodu:" + workspace) ?? "[]");
        if (Array.isArray(legacy)) for (const row of legacy) {
          if (typeof row?.id === "string" && Array.isArray(row.messages)) chats.set(row.id, row);
        }
      } catch { /* Preserve the original for recovery. */ }
    }
    const { records, unreadable } = await invoke<History<T>>("history_load", { workspace });
    if (unreadable) warn("Could not read " + unreadable + " chat file(s). The files were left intact.");
    for (const { revision, chat } of records) {
      const id = key(workspace, chat.id);
      if (!failed.has(id)) versions.set(id, revision);
      chats.set(chat.id, chat);
    }
    for (const row of failed.values()) if (row.workspace === workspace) chats.set(row.chat.id, row.chat);
    return [...chats.values()].sort((a, b) => (b.updated ?? b.created) - (a.updated ?? a.created));
  }

  function save(workspace: string, chat: T) {
    const id = key(workspace, chat.id);
    pending.set(id, { workspace, chat });
    if (writing.has(id)) return;
    const write = async () => {
      while (pending.has(id)) {
        const entry = pending.get(id)!;
        pending.delete(id);
        const revision = crypto.randomUUID();
        try {
          await invoke("history_save", { record: { ...entry, revision }, expected: versions.get(id) ?? null, importing: false });
          if (entry.chat.messages.length) versions.set(id, revision);
          else versions.delete(id);
          failed.delete(id);
        } catch (error) {
          if (!failed.has(id)) warn("Chat history could not be saved. Keep Kodu open. " + String(error));
          failed.set(id, { ...entry, error });
        }
      }
      writing.delete(id);
    };
    writing.set(id, Promise.resolve().then(write));
  }

  async function flush() {
    for (const { workspace, chat } of failed.values()) save(workspace, chat);
    while (writing.size) await Promise.all(writing.values());
    if (failed.size) throw Error("Chat history is unsaved. " + String(failed.values().next().value?.error));
  }
  return { migrateOthers, load, save, flush };
}
