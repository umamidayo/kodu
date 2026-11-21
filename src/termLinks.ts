// Ctrl+click links in the terminal: URLs open in the browser, file paths (with optional :line:col or
// (line,col), as compilers and stack traces print them) open in the editor at that spot.
import type { Terminal, ILink, ILinkProvider } from "@xterm/xterm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { fs, join } from "./api";
import { state } from "./state";
import { toast } from "./ui";
import { openFile } from "./editor";

const URL_RE = /https?:\/\/[^\s"'<>`]+/g;
// Optional drive/relative prefix, folders, a name with an extension, then :line[:col] or (line,col).
const PATH_RE = /(?:[A-Za-z]:[\\/]|\.{1,2}[\\/])?(?:[\w@.+-]+[\\/])*[\w@+-][\w@.+-]*\.[A-Za-z][A-Za-z0-9]{0,7}(?::(\d+)(?::(\d+))?|\((\d+),\s?(\d+)\))?/g;

const isAbsolute = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");

async function openPath(raw: string, cwd: string, line?: number, col?: number) {
  const rel = raw.replace(/\//g, "\\");
  const candidates = isAbsolute(rel) ? [rel] : [join(cwd, rel), ...(state.root ? [join(state.root, rel)] : [])];
  for (const p of candidates) {
    if (await fs.exists(p)) { await openFile(p, line ? { line, col } : {}); return; }
  }
  toast(`Couldn't find ${raw}`, "error", 2500);
}

export function linkProvider(term: Terminal, cwd: string): ILinkProvider {
  const link = (y: number, start: number, text: string, open: () => void): ILink => ({
    range: { start: { x: start + 1, y }, end: { x: start + text.length, y } },
    text,
    activate: (e) => { if (e.ctrlKey || e.metaKey) open(); },
    hover: () => { if (term.element) term.element.title = "Ctrl+click to open"; },
    leave: () => { if (term.element) term.element.title = ""; },
  });
  return {
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1)?.translateToString(true);
      if (!line) return callback(undefined);
      const links: ILink[] = [];
      const taken: [number, number][] = [];
      for (const m of line.matchAll(URL_RE)) {
        const url = m[0].replace(/[.,;:!?)\]}'"]+$/, ""); // trailing punctuation isn't part of the URL
        links.push(link(y, m.index!, url, () => void openUrl(url)));
        taken.push([m.index!, m.index! + url.length]);
      }
      for (const m of line.matchAll(PATH_RE)) {
        const start = m.index!, end = start + m[0].length;
        if (taken.some(([a, b]) => start < b && end > a)) continue; // part of a URL
        const lineNo = m[1] ?? m[3], colNo = m[2] ?? m[4];
        const path = m[0].replace(/(?::\d+(?::\d+)?|\(\d+,\s?\d+\))$/, "");
        // Only clearly-a-path matches: a folder separator or a line number (skips "v1.2", "e.g").
        if (!/[\\/]/.test(path) && !lineNo) continue;
        links.push(link(y, start, m[0], () => void openPath(path, cwd, lineNo ? Number(lineNo) : undefined, colNo ? Number(colNo) : undefined)));
      }
      callback(links.length ? links : undefined);
    },
  };
}
