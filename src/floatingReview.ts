import * as monaco from "monaco-editor";
import { git, relative } from "./api";
import { bus, state } from "./state";
import { h, icon, iconButton, toast } from "./ui";
import { changes, type Change } from "./reviewChanges";

type FileRef = { path: string; model: monaco.editor.ITextModel };
type Hunk = Change & { first: number; last: number };

export function installReview(editor: monaco.editor.IStandaloneCodeEditor, stack: HTMLElement, tabBar: HTMLElement, active: () => FileRef | null) {
  const trigger = iconButton("diff", "Review unstaged changes", toggleReview, "review-trigger");
  const count = h("span");
  trigger.append(count);
  const back = iconButton("chevron-up", "Previous change", () => jump(-1));
  const next = iconButton("chevron-down", "Next change", () => jump(1));
  const previous = h("pre");
  editor.applyFontInfo(previous);
  editor.onDidChangeConfiguration(event => {
    if (event.hasChanged(monaco.editor.EditorOption.fontInfo)) editor.applyFontInfo(previous);
  });
  const label = h("small");
  const title = h("strong");
  const revert = h("button", { class: "review-revert", onclick: restore }, icon("discard"), "Revert change");
  const box = h("section", { class: "review-sheet", role: "dialog", "aria-label": "Unstaged change" },
    h("header", null, title, back, next, iconButton("close", "Close (Escape)", dismiss)),
    h("div", { class: "review-body" },
      h("div", { class: "review-old" }, label, previous)),
    h("footer", null, revert));
  tabBar.append(trigger);
  stack.append(box);
  const highlight = editor.createDecorationsCollection();
  // Independent from the floating comparison so closing it never hides the gutter.
  const markers = editor.createDecorationsCollection();
  let gitStatus = new Map<string, string>();
  let file: FileRef | null = null;
  let base: string | undefined;
  let hunks: Hunk[] = [];
  let selected: Hunk | undefined;
  let navigationFrame = 0;
  let movingBox: Animation | undefined;
  let version = 0, request = 0, timer = 0;

  let pulseTimer = 0;
  function clearPulse() {
    window.clearTimeout(pulseTimer);
    stack.classList.remove("review-pulse");
  }
  function pulse() {
    if (!selected?.after || box.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    stack.classList.add("review-pulse");
    pulseTimer = window.setTimeout(clearPulse, 800);
  }

  function hide() {
    clearPulse();
    stopNavigation();
    highlight.clear();
    selected = undefined;
    box.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.classList.remove("on");
  }
  function updateCount() {
    trigger.hidden = !active();
    trigger.disabled = !hunks.length;
    count.textContent = hunks.length ? String(hunks.length) : "";
    trigger.title = hunks.length ? "Review unstaged changes (" + hunks.length + ")" : "No reviewable unstaged changes";
    trigger.setAttribute("aria-label", trigger.title);
  }
  function dismiss() {
    hide();
    editor.focus();
  }
  function paintMarkers() {
    if (!file || file.model !== editor.getModel() || file.model.isDisposed()) return markers.clear();
    const model = file.model;
    const colors = getComputedStyle(document.documentElement);
    const green = colors.getPropertyValue("--git-u").trim() || "#73c991";
    const red = colors.getPropertyValue("--git-c").trim() || "#e4676b";
    const mark = (first: number, last: number, css: string, color: string): monaco.editor.IModelDeltaDecoration => ({
      range: new monaco.Range(first, 1, last, model.getLineMaxColumn(last)),
      options: {
        isWholeLine: true,
        linesDecorationsClassName: css,
        minimap: { color, position: monaco.editor.MinimapPosition.Gutter },
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    });
    if (base === undefined && state.root && gitStatus.get(relative(state.root, file.path)) === "U" && model.getValueLength()) {
      // Untracked files have no index entry. Don't offer "revert" for their whole contents.
      const end = model.getLineCount();
      markers.set([mark(1, end > 1 && !model.getLineLength(end) ? end - 1 : end, "review-line-marker", green)]);
      return;
    }
    markers.set(hunks.map(h => {
      if (h.after) return mark(h.first, h.last, "review-line-marker", green);
      const end = model.getPositionAt(h.offset).column > 1;
      return mark(h.first, h.first, end ? "review-delete-end" : "review-delete-start", red);
    }));
  }
  function compute() {
    hide();
    hunks = []; updateCount();
    if (!file || file.model.isDisposed() || file.model !== editor.getModel()) return markers.clear();
    if (base === undefined) return paintMarkers();
    const model = file.model;
    version = model.getVersionId();
    if (model.getValueLength() > 2_000_000) return markers.clear();
    const text = model.getValue();
    hunks = changes(base, text).map(change => ({
      ...change,
      first: model.getPositionAt(change.offset).lineNumber,
      last: model.getPositionAt(change.offset + Math.max(0, change.after.length - 1)).lineNumber,
    }));
    paintMarkers();
    updateCount();
  }
  async function readIndex(f: FileRef) {
    if (!state.root) return;
    const path = relative(state.root, f.path);
    if (path.includes("\\") || path.startsWith("../")) return;
    try {
      const data = await git(state.root, ["show", ":./" + path]);
      if (f.model.isDisposed() || data.length > 2_000_000 || /[\0\uFFFD]/.test(data)) return;
      return data.replace(/^\uFEFF/, "").replace(/\r?\n/g, f.model.getEOL());
    } catch { return; }
  }
  async function refresh() {
    const id = ++request;
    const f = active();
    if (!f || f.model !== file?.model || f.path !== file?.path) {
      file = f;
      base = undefined;
      markers.clear();
      hunks = []; updateCount();
      hide();
    }
    if (!f || f.model.getValueLength() > 2_000_000) return;
    const next = await readIndex(f);
    if (id !== request || f.model !== active()?.model) return;
    if (next === base) {
      if (next === undefined) paintMarkers();
      return;
    }
    base = next;
    compute();
  }
  function valid() {
    return file && active()?.model === file.model && file.model.getVersionId() === version;
  }
  let paintId = 0;
  function paintPrevious() {
    const id = ++paintId;
    const change = selected;
    if (!change?.before || !file || !valid()) return;
    const model = file.model;
    const text = change.before.replace(/\r?\n$/, "");
    previous.textContent = text;
    // Use only Monaco's escaped token markup. A slow language load can finish
    // after the user has moved to another change or switched themes.
    void monaco.editor.colorize(text, model.getLanguageId(), { tabSize: model.getOptions().tabSize })
      .then(html => {
        if (id === paintId && selected === change && valid()) previous.innerHTML = html;
      })
      .catch(() => { /* Keep the plain text for unsupported languages. */ });
  }
  bus.on("theme", () => { paintPrevious(); paintMarkers(); });
  editor.onDidChangeModelLanguage(paintPrevious);
  let anchor = { lineNumber: 1, column: 1 };
  function positionReview() {
    if (!movingBox) placeAt(editor.getScrollTop());
  }
  function placeAt(scrollTop: number) {
    if (box.hidden || !selected || !valid()) return;
    const height = stack.clientHeight;
    const gap = 8;
    // Monaco accounts for tabs, wrapping, zoom and horizontal scrolling.
    const { contentLeft, contentWidth, minimap, width, verticalScrollbarWidth } = editor.getLayoutInfo();
    const right = Math.min(contentLeft + contentWidth, width - verticalScrollbarWidth,
      minimap.minimapWidth && minimap.minimapLeft > contentLeft ? minimap.minimapLeft : width) - gap;
    const left = editor.getScrolledVisiblePosition(anchor)?.left ?? contentLeft;
    box.style.maxWidth = Math.max(0, right - contentLeft) + "px";
    box.style.left = Math.max(contentLeft, Math.min(left, right - box.offsetWidth)) + "px";
    const top = editor.getTopForLineNumber(selected.first) - scrollTop;
    const bottom = editor.getBottomForLineNumber(selected.last) - scrollTop;
    const above = Math.floor(top - 2 * gap);
    const below = Math.floor(height - bottom - 2 * gap);
    // Keep a usable comparison above the edit. Near the file start, flip below.
    const minHeight = Math.min(180, box.scrollHeight + 2);
    const flip = above < minHeight && below >= minHeight;
    const room = flip ? below : above;
    const limit = Math.max(0, height - 2 * gap);
    box.style.maxHeight = Math.min(limit, room >= minHeight ? room : limit) + "px";
    const y = flip ? bottom + gap : top - gap - box.offsetHeight;
    box.style.top = Math.round(Math.max(gap, Math.min(y, height - gap - box.offsetHeight))) + "px";
  }
  new ResizeObserver(positionReview).observe(box);
  editor.onDidLayoutChange(positionReview);

  function show() {
    clearPulse();
    if (!selected || !file || !valid()) return hide();
    const { first, last, before, after } = selected;
    let lineNumber = first;
    while (lineNumber < last && !file.model.getLineFirstNonWhitespaceColumn(lineNumber)) lineNumber++;
    anchor = { lineNumber, column: file.model.getLineFirstNonWhitespaceColumn(lineNumber) || 1 };
    // A deletion has no remaining text. Mark its boundary without tinting the next line.
    const atEnd = !after && file.model.getPositionAt(selected.offset).column > 1;
    highlight.set([{
      range: new monaco.Range(first, 1, last, 1),
      options: {
        isWholeLine: true,
        className: after ? "review-active-lines" : atEnd ? "review-gap-after" : "review-gap-before",
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    }]);
    title.textContent = first === last ? "Line " + first : "Lines " + first + "–" + last;
    label.textContent = before ? "Previous" : first === last ? "New line" : "New lines";
    previous.hidden = !before;
    paintPrevious();
    label.parentElement!.classList.toggle("review-added", !before);
    title.textContent += "  ·  " + (hunks.indexOf(selected) + 1) + " of " + hunks.length;
    back.hidden = next.hidden = hunks.length < 2;
    trigger.setAttribute("aria-expanded", "true");
    trigger.classList.add("on");
    box.hidden = false;
    positionReview();
    box.querySelector(".review-body")!.scrollTo(0, 0);
  }
  async function restore() {
    const target = selected;
    const f = file;
    if (!target || !f || !valid()) return hide();
    revert.disabled = true;
    try {
      const index = await readIndex(f);
      if (selected !== target || !valid()) return;
      if (index === undefined || index !== base) {
        hide();
        toast("Git changed. Review the latest change before reverting.");
        void refresh();
        return;
      }
      const start = f.model.getPositionAt(target.offset);
      const end = f.model.getPositionAt(target.offset + target.after.length);
      const range = { startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column };
      if (f.model.getValueInRange(range) !== target.after) return hide();
      editor.pushUndoStop();
      const ok = editor.executeEdits("kodu.review", [{ range, text: target.before }]);
      editor.pushUndoStop();
      dismiss();
      if (ok) toast("Change reverted. Ctrl+Z to undo.");
    } finally { revert.disabled = false; }
  }

  hide();
  updateCount();
  bus.on("active-editor", refresh);
  bus.on("git-status", status => { gitStatus = status as Map<string, string>; void refresh(); });
  editor.onDidChangeModel(() => { window.clearTimeout(timer); markers.clear(); hide(); hunks = []; updateCount(); base = undefined; });
  editor.onDidChangeModelContent(() => {
    hide();
    hunks = []; updateCount();
    window.clearTimeout(timer);
    timer = window.setTimeout(compute, 240);
  });
  // Pick the edit closest to the middle of the visible code. Keep the last
  // comparison pinned when scrolling through an unchanged stretch.
  function nearest(visibleOnly: boolean) {
    const ranges = editor.getVisibleRanges();
    if (!ranges.length) return visibleOnly ? undefined : hunks[0];
    const middle = (ranges[0].startLineNumber + ranges[ranges.length - 1].endLineNumber) / 2;
    let best: Hunk | undefined;
    let distance = Infinity;
    for (const h of hunks) {
      if (visibleOnly && !ranges.some(r => h.first <= r.endLineNumber && h.last >= r.startLineNumber)) continue;
      const d = Math.max(0, middle - h.last, h.first - middle);
      if (d < distance) { best = h; distance = d; }
    }
    return best;
  }
  function toggleReview() {
    if (!box.hidden) return dismiss();
    selected = nearest(true) ?? nearest(false);
    revealSelected();
  }

  function stopNavigation() {
    cancelAnimationFrame(navigationFrame);
    navigationFrame = 0;
    movingBox?.cancel();
    movingBox = undefined;
  }
  stack.addEventListener("wheel", e => {
    if (!box.contains(e.target as Node)) stopNavigation();
  }, { capture: true, passive: true });
  stack.addEventListener("pointerdown", e => {
    if (!box.contains(e.target as Node)) stopNavigation();
  }, true);
  editor.onKeyDown(stopNavigation);

  function revealSelected() {
    if (!selected || !valid()) return hide();
    // Capture the actual painted box so repeated arrow clicks can reverse mid-flight.
    const origin = box.hidden ? null : box.getBoundingClientRect();
    stopNavigation();
    show();
    const height = editor.getLayoutInfo().height;
    const start = editor.getScrollTop();
    const center = (editor.getTopForLineNumber(selected.first) + editor.getBottomForLineNumber(selected.first)) / 2;
    const end = Math.max(0, Math.min(center - height / 2, editor.getScrollHeight() - height));
    const distance = end - start;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      editor.revealLineInCenter(selected.first, monaco.editor.ScrollType.Immediate);
      return;
    }
    // Slow down continuously as the target approaches, independent of frame rate.
    const duration = 580 + Math.min(360, Math.abs(distance) * 0.24);
    if (origin) {
      // Measure the destination at the final scroll offset, not at each passing edit.
      placeAt(end);
      const parent = stack.getBoundingClientRect();
      const motion = box.animate([
        { left: origin.left - parent.left + "px", top: origin.top - parent.top + "px",
          width: origin.width + "px", height: origin.height + "px" },
        { left: box.style.left, top: box.style.top,
          width: box.offsetWidth + "px", height: box.offsetHeight + "px" },
      ], { duration, easing: "cubic-bezier(.22,.65,.32,1)" });
      movingBox = motion;
      motion.onfinish = () => {
        if (movingBox !== motion) return;
        movingBox = undefined;
        positionReview();
      };
    }
    let pulsed = false;
    const started = performance.now();
    function step(now: number) {
      const t = Math.max(0, Math.min(1, (now - started) / duration));
      const eased = 1 - Math.pow(1 - t, 3);
      editor.setScrollTop(start + distance * eased, monaco.editor.ScrollType.Immediate);
      // Wait for long jumps to bring the highlighted lines into view.
      if (!pulsed && Math.abs(distance * (1 - eased)) < Math.min(48, height / 4)) {
        pulsed = true;
        pulse();
      }
      navigationFrame = t < 1 ? requestAnimationFrame(step) : 0;
    }
    navigationFrame = requestAnimationFrame(step);
  }
  function jump(step: number) {
    if (!selected || !valid()) return;
    selected = hunks[(hunks.indexOf(selected) + step + hunks.length) % hunks.length];
    revealSelected();
  }
  editor.onDidScrollChange(e => {
    if (box.hidden || !valid()) return;
    if (!e.scrollTopChanged) {
      if (e.scrollLeftChanged) positionReview();
      return;
    }
    positionReview();
    if (navigationFrame || movingBox || revert.disabled) return;
    const visible = nearest(true);
    if (visible && visible !== selected) {
      selected = visible;
      show();
      pulse();
    }
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !box.hidden) {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    }
  }, true);
}
