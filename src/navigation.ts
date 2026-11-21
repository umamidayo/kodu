// Back / Forward through recently visited code locations (Alt+Left / Alt+Right, mouse side buttons),
// like VS Code's "Go Back". A new entry is recorded when you switch files or jump more than a few
// lines (go to definition, search results, clicking far away); small cursor moves update the current one.
import { bus } from "./state";
import { fs, samePath } from "./api";
import { activeFile, openFile } from "./editor";

interface Loc { path: string; line: number; col: number }

const MAX = 50;
const JUMP = 10; // lines; moves smaller than this stay in the current entry
let stack: Loc[] = [];
let index = -1;
let navigating = false;

function here(): Loc | null {
  const af = activeFile();
  if (!af) return null;
  const pos = af.selection?.getPosition();
  return { path: af.path, line: pos?.lineNumber ?? 1, col: pos?.column ?? 1 };
}

function record() {
  if (navigating) return;
  const loc = here();
  if (!loc) return;
  const top = stack[index];
  if (top && samePath(top.path, loc.path) && Math.abs(top.line - loc.line) <= JUMP) {
    top.line = loc.line;
    top.col = loc.col;
    return;
  }
  stack = stack.slice(0, index + 1); // a new jump drops the forward history, like a browser
  stack.push(loc);
  if (stack.length > MAX) stack.shift();
  index = stack.length - 1;
}

async function go(delta: -1 | 1) {
  record(); // make sure the current position is saved before leaving it
  while (index + delta >= 0 && index + delta < stack.length) {
    index += delta;
    const loc = stack[index];
    if (!(await fs.exists(loc.path))) { // deleted since: drop it and keep going
      stack.splice(index, 1);
      if (delta > 0) index--;
      continue;
    }
    navigating = true;
    try {
      await openFile(loc.path, { line: loc.line, col: loc.col });
    } finally {
      // Let the cursor events from opening the file settle before recording again.
      setTimeout(() => { navigating = false; }, 0);
    }
    return;
  }
}

export const goBack = () => go(-1);
export const goForward = () => go(1);

export function initNavigation() {
  bus.on("active-editor", record);
  bus.on("cursor", record);
  // Mouse side buttons (button 3 = back, 4 = forward).
  window.addEventListener("mouseup", (e) => {
    if (e.button === 3) { e.preventDefault(); void goBack(); }
    else if (e.button === 4) { e.preventDefault(); void goForward(); }
  });
}
