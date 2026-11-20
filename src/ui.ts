// Tiny DOM helpers and shared widgets (toast, input box, confirm, context menu).

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; style?: string };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === "class") el.className = String(v);
      else if (k in el && k !== "style" && k !== "list") (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function icon(name: string, extra = ""): HTMLElement {
  return h("i", { class: `codicon codicon-${name} ${extra}`.trim() });
}

export function iconButton(name: string, title: string, onClick: (e: MouseEvent) => void, extra = ""): HTMLButtonElement {
  const b = h("button", { class: `icon-btn ${extra}`.trim(), title, onclick: (e: MouseEvent) => { e.stopPropagation(); onClick(e); } }, icon(name));
  return b;
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

// ---- Toasts ----
let toastHost: HTMLElement | null = null;
export function toast(message: string, kind: "info" | "error" | "success" = "info", ms = 4000, action?: { label: string; run: () => void }) {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts" });
    document.body.append(toastHost);
  }
  // Errors get a copy button so the details can be pasted into a bug report or a chat.
  const copyBtn = kind === "error"
    ? h("button", { class: "toast-copy", title: "Copy error to clipboard", onclick: (e: MouseEvent) => {
        e.stopPropagation();
        void copyError(message).then((ok) => {
          clear(copyBtn!);
          copyBtn!.append(icon(ok ? "check" : "error"));
          copyBtn!.title = ok ? "Copied" : "Copy failed";
        });
      } }, icon("copy"))
    : null;
  const t = h("div", { class: `toast ${kind}` }, icon(kind === "error" ? "error" : kind === "success" ? "pass" : "info"), h("span", { class: "toast-msg" }, message),
    action ? h("button", { class: "btn small primary toast-action", onclick: (e: MouseEvent) => { e.stopPropagation(); t.remove(); action.run(); } }, action.label) : null,
    copyBtn);
  t.onclick = () => t.remove();
  toastHost.append(t);
  // Auto-dismiss, but never while the pointer is on the toast (time to read it or click Copy).
  let timer = 0;
  const arm = () => { timer = window.setTimeout(() => t.remove(), kind === "error" ? Math.max(ms, 8000) : ms); };
  t.addEventListener("mouseenter", () => clearTimeout(timer));
  t.addEventListener("mouseleave", () => { clearTimeout(timer); timer = window.setTimeout(() => t.remove(), 2500); });
  arm();
}

/** Copies an error with a timestamp header so it reads well when pasted elsewhere. */
export async function copyError(message: string): Promise<boolean> {
  const when = new Date().toLocaleString();
  const text = `Kodu error (${when})\n${message}`;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The async clipboard API refuses when the document isn't focused; the legacy copy
    // command still works from a click handler.
    const ta = h("textarea", { style: "position:fixed;left:-9999px;top:0;opacity:0" }) as HTMLTextAreaElement;
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

// ---- Modal input box (VS Code "quick input" style) ----
export function inputBox(opts: { title: string; value?: string; placeholder?: string; password?: boolean; selectBaseName?: boolean }): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h("input", { class: "quick-input-field", type: opts.password ? "password" : "text", placeholder: opts.placeholder ?? "", value: opts.value ?? "" });
    const box = h("div", { class: "quick-input" }, h("div", { class: "quick-input-title" }, opts.title), input);
    const overlay = h("div", { class: "overlay" }, box);
    const done = (v: string | null) => {
      overlay.remove();
      resolve(v);
    };
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) done(null); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") done(input.value);
      if (e.key === "Escape") done(null);
      e.stopPropagation();
    });
    document.body.append(overlay);
    input.focus();
    if (opts.selectBaseName && opts.value) {
      const dot = opts.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : opts.value.length);
    } else input.select();
  });
}

export function confirmBox(message: string, okLabel = "OK", danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => { overlay.remove(); resolve(v); };
    const ok = h("button", { class: `btn ${danger ? "danger" : "primary"}`, onclick: () => done(true) }, okLabel);
    const box = h("div", { class: "dialog" }, h("div", { class: "dialog-msg" }, message), h("div", { class: "dialog-actions" }, h("button", { class: "btn", onclick: () => done(false) }, "Cancel"), ok));
    const overlay = h("div", { class: "overlay center" }, box);
    overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") done(false); e.stopPropagation(); });
    document.body.append(overlay);
    ok.focus();
  });
}

// ---- Context menu ----
export interface MenuItem {
  label: string;
  icon?: string;
  keybinding?: string;
  danger?: boolean;
  action: () => void;
}

export function contextMenu(x: number, y: number, items: (MenuItem | "-")[]) {
  document.querySelector(".context-menu")?.remove();
  const menu = h("div", { class: "context-menu" });
  for (const it of items) {
    if (it === "-") { menu.append(h("div", { class: "menu-sep" })); continue; }
    menu.append(h("div", { class: `menu-item ${it.danger ? "danger" : ""}`, onclick: () => { menu.remove(); it.action(); } },
      it.icon ? icon(it.icon) : h("span", { class: "menu-icon-space" }), h("span", { class: "menu-label" }, it.label), it.keybinding ? h("span", { class: "menu-key" }, it.keybinding) : null));
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - r.height - 4)}px`;
  const close = (e: Event) => {
    if (!menu.contains(e.target as Node)) { menu.remove(); window.removeEventListener("mousedown", close, true); }
  };
  setTimeout(() => window.addEventListener("mousedown", close, true));
}

/** Makes `sash` resize something by dragging; `onDrag` gets the pointer delta from the drag start. */
export function makeSash(sash: HTMLElement, axis: "x" | "y", onStart: () => number, onDrag: (start: number, delta: number) => void) {
  sash.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const start = onStart();
    const origin = axis === "x" ? e.clientX : e.clientY;
    sash.setPointerCapture(e.pointerId);
    document.body.classList.add(axis === "x" ? "resizing-x" : "resizing-y");
    const move = (ev: PointerEvent) => onDrag(start, (axis === "x" ? ev.clientX : ev.clientY) - origin);
    const up = () => {
      sash.removeEventListener("pointermove", move);
      sash.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing-x", "resizing-y");
    };
    sash.addEventListener("pointermove", move);
    sash.addEventListener("pointerup", up);
  });
}

export function debounce<T extends unknown[]>(fn: (...args: T) => void, ms: number) {
  let t: number | undefined;
  return (...args: T) => {
    clearTimeout(t);
    t = window.setTimeout(() => fn(...args), ms);
  };
}

export function fuzzyScore(query: string, target: string): number {
  // Subsequence match; rewards consecutive chars, word starts and matches in the file name.
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  const nameStart = t.lastIndexOf("/") + 1;
  let score = 0, ti = 0, streak = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const c = q[qi];
    if (c === " ") continue;
    const found = t.indexOf(c, ti);
    if (found < 0) return 0;
    streak = found === ti ? streak + 1 : 0;
    score += 1 + streak * 2 + (found >= nameStart ? 2 : 0) + (found === 0 || "/_-. ".includes(t[found - 1]) ? 3 : 0);
    ti = found + 1;
  }
  return score - target.length * 0.01;
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
