// Keep larger outputs out of localStorage and the model request. The transcript
// retains a small excerpt and the key, including when it is cloned for a fork.
export type LogRef = [number, string];
const PER_WORKSPACE = 256;
const MAX_CHARS = 96_000;

export function boundedLog(output: string) {
  if (output.length <= MAX_CHARS) return output;
  const half = MAX_CHARS / 2 - 50; // reserve space for the omission notice
  return output.slice(0, half) + "\n… [" + (output.length - half * 2) +
    " characters omitted from saved log] …\n" + output.slice(-half);
}

let connection: Promise<IDBDatabase> | undefined;
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("kodu-tool-logs", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("logs");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
  }).catch(error => { connection = undefined; throw error; });
}

// Keys are [workspace, milliseconds, random id]. Using only the keys to prune
// old entries avoids loading any of their output into the chat renderer.
const range = (workspace: string) => IDBKeyRange.bound([workspace], [workspace, []]);
async function changeLogs(workspace: string, entry?: { ref: LogRef; output: string }) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("logs", "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore("logs");
    if (!entry) return void store.delete(range(workspace));
    store.put(entry.output, [workspace, ...entry.ref]);
    const keys = store.getAllKeys(range(workspace));
    keys.onsuccess = () => {
      for (let i = 0; i < keys.result.length - PER_WORKSPACE; i++) store.delete(keys.result[i]);
    };
  });
}

/** Short outputs survive both transcript caps without a separate copy. */
export function retainLog(workspace: string, output: string): LogRef | undefined {
  if (output.length <= 2_000) return;
  const ref: LogRef = [Date.now(), crypto.randomUUID()];
  // Do not stall tools (or abort a run) if storage is unavailable. The viewer
  // explicitly labels the fallback excerpt if the log could not be retrieved.
  void changeLogs(workspace, { ref, output: boundedLog(output) }).catch(() => {});
  return ref;
}

export async function readLog(workspace: string, ref: LogRef): Promise<string | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction("logs").objectStore("logs").get([workspace, ...ref]);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function clearLogs(workspace: string) {
  return changeLogs(workspace);
}
