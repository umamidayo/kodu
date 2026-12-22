import { invoke } from "@tauri-apps/api/core";
import { search } from "./api";

type SearchArgs = { query: string; path?: string; regex?: boolean; k?: number };
type Hit = { path: string; start: number; end: number; score: number; text: string };

export async function searchText(root: string, { query, path, regex }: SearchArgs, limit = 200) {
  if (!query) return "Error: Provide text or a regular expression to search for.";
  const matches = await search(root, query, !!regex, false, limit + 1, path);
  if (!matches.length) return "No matches.";
  const lines = matches.slice(0, limit).map(m => `${m.path}:${m.line}: ${m.text.trim().slice(0, 300)}`);
  if (matches.length > limit) lines.push(`… Showing the first ${limit} ${limit === 1 ? "match" : "matches"}. Narrow the query or path.`);
  return lines.join("\n");
}

// Prefer explicit terms over guessing one word from a natural-language question.
function literalTerm(query: string) {
  if (/^[\p{L}\p{N}_$./:\\-]+$/u.test(query)) return query;
  return query.match(/["`]([^"`\n]+)["`]/)?.[1]
    ?? query.match(/\b[A-Za-z]\w*(?:_\w+|[a-z][A-Z]\w*|(?=\())\b/)?.[0];
}

export async function searchCodebase(root: string, args: SearchArgs) {
  const query = String(args.query ?? "").trim();
  if (!query) return "Error: Provide a codebase search query.";
  const k = Math.min(25, Math.max(1, Math.floor(Number(args.k) || 8)));
  const path = args.path;
  let reason: string;
  try {
    const hits = await invoke<Hit[]>("index_search", { root, query, k, path });
    if (hits.length) return hits.map(h =>
      `<hit path="${h.path}" lines="${h.start}-${h.end}" score="${h.score.toFixed(3)}">\n${h.text.slice(0, 2000)}\n</hit>`
    ).join("\n\n");
    reason = "No indexed chunks in this scope.";
  } catch (err) {
    const message = String(err);
    if (message.startsWith("Invalid search scope:")) return "Error: " + message;
    reason = /index not built/i.test(message) ? "Index not built." : "Semantic search unavailable. " + message;
  }
  const term = literalTerm(query);
  if (!term) return reason + " Try search_files with a specific identifier or build the index.";
  const result = await searchText(root, { query: term, path }, k);
  return reason + " Local text fallback for " + JSON.stringify(term) + "\n" + result;
}
