/** A text format also works for providers whose own CLI handles tools. */
export const DESIGN_HINT = [
  "For interactive design or mockup requests, use Markdown fences headed 'kodu-html stable-id Short title' with self-contained offline HTML/CSS/JS, or 'kodu-jsx stable-id Short title' defining function App() with React 18 global and no imports. No project files until asked to implement.",
  "Put variants in one reply with distinct IDs. Reuse an ID with complete new source for a revision. For choices use a kodu-options fence, one short option per line. For downloadable reports use a 'kodu-file name.md' fence (txt, md, csv, json).",
  "Markdown reports support PDF and DOCX exports. For vector art use a 'kodu-svg stable-id Short title' fence containing a complete static SVG with viewBox, inline presentation attributes and local gradients. No scripts, CSS, animations, links or external resources. PNG export is built in.",
].join(" ");

export interface Design { id: string; title: string; type: "html" | "jsx" | "svg"; code: string; revision: number }
export type Versions = Map<string, Design[]>;

export function designHeader(lang: string) {
  const m = /^kodu-(html|jsx|svg)\s+([a-z0-9_-]{1,48})(?:\s+(.{1,80}))?$/i.exec(lang.trim());
  if (!m) return;
  return { id: m[2], title: m[3] || m[2], type: m[1].toLowerCase() as Design["type"] };
}

export function fileName(lang: string) {
  return /^kodu-file\s+([\w -]{1,80}\.(?:md|txt|csv|json))$/i.exec(lang.trim())?.[1];
}

export function revision(versions: Versions, lang: string, code: string) {
  const header = designHeader(lang);
  if (!header) return;
  const all = versions.get(header.id) ?? [];
  const design = { ...header, code, revision: all.length + 1 };
  all.push(design);
  versions.set(header.id, all);
  return design;
}

export function previewSource(code: string) {
  // Never grant same-origin access to this document. Disable network resources,
  // nested browsing, plugins, form posts, workers and ambient capabilities.
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'";
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
    '"><meta name="referrer" content="no-referrer"><style>body{font:14px system-ui;background:white;color:#20222a}</style>' +
    '<script>addEventListener("click",e=>{if(e.target.closest?.("a,area"))e.preventDefault()},true);' +
    'addEventListener("error",e=>{const p=document.createElement("pre");p.textContent=e.message;document.body?.append(p)})</script>' + code;
}
