import { h, icon, iconButton } from "./ui";
import { store } from "./state";
import "./quietChat.css";

/** Keep chat popups attached to the floating window as it moves and resizes. */
export function chatPopover(trigger: HTMLButtonElement, panel: HTMLElement, onOpen?: () => void) {
  const group = h("div", { class: "chat-popover" }, trigger, panel);
  const close = () => {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
  };
  const outside = (e: Event) => { if (!group.contains(e.target as Node)) close(); };
  close();
  trigger.addEventListener("click", () => {
    if (!panel.hidden) return close();
    onOpen?.();
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    panel.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
  });
  group.addEventListener("keydown", e => {
    if (e.key !== "Escape" || panel.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    close();
    trigger.focus();
  });
  return { group, close };
}

export function chatActions(history: () => void, transfer: () => void, compact: () => void) {
  const trigger = h("button", { class: "icon-btn", title: "More chat actions", "aria-label": "More chat actions" }, icon("ellipsis"));
  const item = (glyph: string, label: string, run: () => void) =>
    h("button", { onclick: () => { close(); trigger.focus(); run(); } }, icon(glyph), label);
  const panel = h("div", { class: "chat-actions chat-popup" },
    item("history", "Chat History", history),
    item("terminal", "Send Chat to CLI", transfer),
    item("fold-down", "Compact Chat", compact));
  const { group, close } = chatPopover(trigger, panel);
  return group;
}

export function installChatWindow(host: HTMLElement) {
  const header = host.querySelector<HTMLElement>(".chat-header")!;
  const tabs = header.querySelector(".chat-tabs");
  const expand = iconButton("screen-full", "Expand chat", () => {
    expanded = !expanded;
    store.set("chat:expanded", expanded);
    layout();
  });
  const restore = h("button", {
    class: "chat-restore", "aria-label": "Restore chat",
    onclick: () => {
      host.classList.remove("chat-minimized");
      host.querySelector<HTMLElement>(host.classList.contains("history-open") ? ".thread-history input" : ".chat-input")?.focus();
    },
  }, icon("comment-discussion"), h("span", { class: "restore-label" }, "New Chat"), icon("chevron-up"));
  const minimize = iconButton("chrome-minimize", "Minimize chat", () => {
    host.classList.add("chat-minimized");
    restore.focus();
  });
  minimize.setAttribute("aria-label", "Minimize chat");
  host.append(restore);
  header.insertBefore(minimize, header.lastElementChild);
  header.insertBefore(expand, header.lastElementChild);
  host.classList.add("quiet-chat");
  let expanded = store.get<boolean>("chat:expanded", false);
  const rect = store.get("chat:float", { x: -1, y: 46, w: 460, h: 730 });
  function layout() {
    const w = Math.min(innerWidth - 24, expanded ? innerWidth * .93 : rect.w);
    const height = Math.min(innerHeight - 80, expanded ? innerHeight - 80 : rect.h);
    const x = expanded ? (innerWidth - w) / 2 : rect.x < 0 ? innerWidth - w - 16 : rect.x;
    const y = expanded ? 44 : rect.y;
    Object.assign(host.style, {
      width: w + "px", height: height + "px",
      left: Math.max(8, Math.min(x, innerWidth - w - 8)) + "px",
      top: Math.max(34, Math.min(y, innerHeight - height - 28)) + "px",
    });
    host.classList.toggle("chat-wide", expanded);
    expand.title = expanded ? "Restore floating chat" : "Expand chat";
    expand.setAttribute("aria-label", expand.title);
    expand.replaceChildren(icon(expanded ? "screen-normal" : "screen-full"));
  }
  const resize = h("span", { class: "chat-resize", title: "Resize chat" });
  host.append(resize);
  for (const grip of [header, resize]) {
    grip.onpointerdown = e => {
      if (expanded || host.classList.contains("with-design") || e.button !== 0 || !e.isPrimary) return;
      // Tab reordering and header controls own their own pointer gestures.
      if (grip === header && e.target !== header && e.target !== tabs) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const start = host.getBoundingClientRect();
      grip.onpointermove = move => {
        const dx = move.clientX - e.clientX, dy = move.clientY - e.clientY;
        if (grip === resize) {
          rect.w = Math.max(360, Math.min(innerWidth - start.left - 8, start.width + dx));
          rect.h = Math.max(420, Math.min(innerHeight - start.top - 28, start.height + dy));
          rect.x = start.left;
        } else {
          rect.x = Math.max(8, Math.min(innerWidth - start.width - 8, start.left + dx));
          rect.y = Math.max(34, Math.min(innerHeight - start.height - 28, start.top + dy));
        }
        layout();
      };
      grip.onlostpointercapture = event => {
        if (event.pointerId !== e.pointerId || event.target !== grip) return;
        grip.onpointermove = null;
        grip.onlostpointercapture = null;
        store.set("chat:float", rect);
      };
    };
  }
  window.addEventListener("resize", layout);
  layout();
}
