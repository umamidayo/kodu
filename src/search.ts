// Find in files (Ctrl+Shift+F) with regex / case toggles and replace-all.
import { search as runSearch, SearchMatch, join, relDir } from "./api";
import { fileIconEl } from "./icons";
import { state, bus } from "./state";
import { h, icon, iconButton, clear, debounce, escapeHtml, toast, confirmBox } from "./ui";
import { openFile, getFileContent, setFileContent } from "./editor";

let input: HTMLInputElement;
let replaceInput: HTMLInputElement;
let includeInput: HTMLInputElement;
let resultsEl: HTMLElement;
let summaryEl: HTMLElement;
let useRegex = false;
let caseSensitive = false;
let lastResults: SearchMatch[] = [];
const collapsed = new Set<string>();

export function initSearch(host: HTMLElement) {
  input = h("input", { class: "field", placeholder: "Search", spellcheck: false });
  replaceInput = h("input", { class: "field", placeholder: "Replace", spellcheck: false });
  includeInput = h("input", { class: "field", placeholder: "Include files (e.g. src/, .ts)", spellcheck: false });
  const regexBtn = iconButton("regex", "Use Regular Expression", () => { useRegex = !useRegex; regexBtn.classList.toggle("on", useRegex); run(); });
  const caseBtn = iconButton("case-sensitive", "Match Case", () => { caseSensitive = !caseSensitive; caseBtn.classList.toggle("on", caseSensitive); run(); });
  summaryEl = h("div", { class: "search-summary" });
  resultsEl = h("div", { class: "search-results" });

  host.append(
    h("div", { class: "view-header" }, h("span", { class: "view-title-text" }, "SEARCH"), h("span", { class: "spacer" }),
      iconButton("clear-all", "Clear", () => { input.value = ""; replaceInput.value = ""; run(); })),
    h("div", { class: "search-form" },
      h("div", { class: "field-row" }, input, caseBtn, regexBtn),
      h("div", { class: "field-row" }, replaceInput, iconButton("replace-all", "Replace All", () => replaceAll())),
      includeInput),
    summaryEl, resultsEl,
  );

  const deb = debounce(run, 250);
  input.addEventListener("input", deb);
  includeInput.addEventListener("input", deb);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });

  bus.on("search-in", (p) => { includeInput.value = (p as string) || ""; focusSearch(); });
}

export function focusSearch(text?: string) {
  bus.emit("show-view", "search");
  if (text) input.value = text;
  input.focus();
  input.select();
  if (text) run();
}

let runId = 0;
async function run() {
  const q = input.value;
  const id = ++runId;
  if (!q || !state.root) { lastResults = []; render(); return; }
  summaryEl.textContent = "Searching…";
  try {
    let res = await runSearch(state.root, q, useRegex, caseSensitive, 5000);
    const inc = includeInput.value.trim().replace(/\\/g, "/");
    if (inc) {
      const parts = inc.split(",").map((s) => s.trim().replace(/^\*/, "")).filter(Boolean);
      res = res.filter((m) => parts.some((p) => m.path.includes(p)));
    }
    if (id !== runId) return;
    lastResults = res;
  } catch (err) {
    if (id !== runId) return;
    lastResults = [];
    summaryEl.textContent = String(err);
    clear(resultsEl);
    return;
  }
  render();
}

function render() {
  clear(resultsEl);
  if (!lastResults.length) { summaryEl.textContent = input.value ? "No results found." : ""; return; }
  const byFile = new Map<string, SearchMatch[]>();
  for (const m of lastResults) {
    if (!byFile.has(m.path)) byFile.set(m.path, []);
    byFile.get(m.path)!.push(m);
  }
  summaryEl.textContent = `${lastResults.length}${lastResults.length >= 5000 ? "+" : ""} results in ${byFile.size} files`;
  const frag = document.createDocumentFragment();
  for (const [path, matches] of byFile) {
    const isCollapsed = collapsed.has(path);
    const name = path.split("/").pop()!;
    const dir = relDir(path);
    frag.append(h("div", { class: "result-file", title: path, onclick: () => { isCollapsed ? collapsed.delete(path) : collapsed.add(path); render(); } },
      icon(isCollapsed ? "chevron-right" : "chevron-down"), fileIconEl(name), h("span", { class: "result-name" }, name), h("span", { class: "muted" }, dir), h("span", { class: "count-badge" }, String(matches.length))));
    if (isCollapsed) continue;
    for (const m of matches) {
      const line = h("div", { class: "result-line", title: `${path}:${m.line}`, onclick: () => state.root && openFile(join(state.root, ...path.split("/")), { line: m.line, col: m.col, endCol: m.col + m.len, preview: true }) });
      const chars = [...m.text];
      const start = m.col - 1;
      const lead = chars.slice(0, start).join("");
      const trimmed = lead.trimStart();
      const before = trimmed.length > 12 ? "…" + trimmed.slice(-12) : trimmed;
      line.innerHTML = `${escapeHtml(before)}<mark>${escapeHtml(chars.slice(start, start + m.len).join(""))}</mark>${escapeHtml(chars.slice(start + m.len).join(""))}`;
      line.prepend(h("span", { class: "match-number" }, String(m.line)));
      frag.append(line);
    }
  }
  resultsEl.append(frag);
}

async function replaceAll() {
  if (!state.root || !lastResults.length) return;
  const files = [...new Set(lastResults.map((m) => m.path))];
  if (!(await confirmBox(`Replace ${lastResults.length} occurrences across ${files.length} files with "${replaceInput.value}"?`, "Replace All"))) return;
  const flags = caseSensitive ? "g" : "gi";
  const re = new RegExp(useRegex ? input.value : input.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  let changed = 0;
  for (const rel of files) {
    const path = join(state.root, ...rel.split("/"));
    try {
      const text = await getFileContent(path);
      // Regex mode supports $1-style group references; plain mode inserts the text literally.
      const next = useRegex ? text.replace(re, replaceInput.value) : text.replace(re, () => replaceInput.value);
      if (next !== text) { await setFileContent(path, next); changed++; }
    } catch (err) {
      toast(`${rel}: ${err}`, "error");
    }
  }
  toast(`Replaced in ${changed} files`, "success");
  run();
}
