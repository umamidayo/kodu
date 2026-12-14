import { diffLines } from "diff";

export interface Change {
  offset: number;
  before: string;
  after: string;
}

// Offsets refer to the current buffer, including its native line endings.
export function changes(base: string, text: string): Change[] {
  const result: Change[] = [];
  let offset = 0;
  let current: Change | undefined;
  for (const part of diffLines(base, text, { timeout: 45, maxEditLength: 3000 }) ?? []) {
    if (!part.added && !part.removed) {
      current = undefined;
    } else {
      if (!current) {
        current = { offset, before: "", after: "" };
        result.push(current);
      }
      if (part.added) current.after += part.value;
      else current.before += part.value;
    }
    if (!part.removed) offset += part.value.length;
  }
  return result;
}
