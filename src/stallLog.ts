// Dev-only: records main-thread stalls (long tasks) with timestamps to <config>/stall.log,
// so a freeze leaves evidence even when there is no terminal output.
import { fs, join } from "./api";

const MIN_MS = 200;
const MAX_LINES = 300;
const lines: string[] = [];
let pending: Promise<void> | null = null;

function record(line: string) {
  lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  console.warn(line);
  // Coalesce writes: a burst of stalls rewrites the file once.
  if (pending) return;
  pending = (async () => {
    await new Promise((r) => setTimeout(r, 500));
    pending = null;
    const path = join(await fs.configDir(), "stall.log");
    await fs.writeFile(path, lines.join("\n") + "\n").catch(() => {});
  })();
}

export function initStallLog() {
  if (!import.meta.env.DEV || typeof PerformanceObserver === "undefined") return;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < MIN_MS) continue;
        record(`${new Date().toISOString()} main-thread stall ${Math.round(e.duration)}ms`);
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    /* longtask not supported in this WebView */
  }
}
