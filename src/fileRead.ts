// Pages must fit before the chat tool's generic head/tail truncation runs.
export const TOOL_RESULT_LIMIT = 40_000;
const BODY_LIMIT = TOOL_RESULT_LIMIT - 1_000;
const PAGE_LINES = 2_000;

type ReadOptions = { start_line?: number; end_line?: number; continuation?: string };

// Bind the cursor to the resolved path, editor contents and requested range.
// This is a change detector only. Every call still goes through readablePath.
async function revision(path: string, text: string, cursor: string) {
  const bytes = new TextEncoder().encode(cursor + "\0" + path + "\0" + text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest, 0, 12), b => b.toString(16).padStart(2, "0")).join("");
}

export async function readFilePage(path: string, text: string, options: ReadOptions): Promise<string> {
  let line = options.start_line ?? 1;
  let end = options.end_line;
  let column = 0;
  if (options.continuation !== undefined) {
    if (options.start_line !== undefined || end !== undefined)
      return "Error: use only path and continuation to resume a read.";
    const match = /^((\d+):(\d+):(\d+)):([a-f0-9]{24})$/.exec(options.continuation);
    if (!match) return "Error: invalid continuation. Read the file again.";
    if (match[5] !== await revision(path, text, match[1]))
      return "Error: the file changed or the continuation does not match. Read the current file again.";
    line = Number(match[2]);
    column = Number(match[3]);
    end = Number(match[4]) || undefined;
  }
  if (!Number.isSafeInteger(line) || line < 1 || (end !== undefined && (!Number.isSafeInteger(end) || end < line)))
    return "Error: start_line and end_line must be positive, inclusive line numbers in order.";
  if (!text) return "(empty file)";

  // Scan up to the requested page without allocating one string per line of a large file.
  let pos = 0;
  for (let n = 1; n < line; n++) {
    const newline = text.indexOf("\n", pos);
    if (newline < 0 || newline + 1 === text.length) return "Error: start_line is past the end of the file.";
    pos = newline + 1;
  }
  const rows: string[] = [];
  let used = 0;
  while (pos < text.length && line <= (end ?? Infinity) && rows.length < PAGE_LINES) {
    const newline = text.indexOf("\n", pos + column);
    const stop = newline < 0 ? text.length : newline - Number(text[newline - 1] === "\r");
    const prefix = column ? line + ":" + (column + 1) + "\t" : line + "\t";
    const room = BODY_LIMIT - used - prefix.length;
    if (stop - pos - column > room) {
      if (rows.length) break;
      // Only split a line when it cannot fit on a page by itself.
      let cut = pos + column + room;
      if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
      rows.push(prefix + text.slice(pos + column, cut));
      column = cut - pos;
      break;
    }
    const row = prefix + text.slice(pos + column, stop);
    rows.push(row);
    used += row.length + 1;
    column = 0;
    pos = newline < 0 ? text.length : newline + 1;
    line++;
  }
  const body = rows.join("\n");
  if (pos >= text.length || (end !== undefined && line > end)) return body;
  const cursor = [line, column, end ?? 0].join(":");
  const token = cursor + ":" + await revision(path, text, cursor);
  const next = "line " + line + (column ? ", column " + (column + 1) : "");
  return body + '\n\n[More from ' + next + '. Call read_file with the same path and continuation="' + token + '".]';
}
