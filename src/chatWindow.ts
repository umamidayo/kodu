import { h, icon, iconButton } from "./ui";
import { store } from "./state";
import "./quietChat.css";

export function installChatWindow(host: HTMLElement) {
  const header = host.querySelector<HTMLElement>(".chat-header")!;
  const handle = h("span", { class: "chat-grip", title: "Drag chat" }, icon("gripper"));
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
  header.prepend(handle);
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
  for (const grip of [handle, resize]) {
    grip.onpointerdown = e => {
      if (expanded || e.button !== 0) return;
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
      grip.onlostpointercapture = () => {
        grip.onpointermove = null;
        store.set("chat:float", rect);
      };
    };
  }
  window.addEventListener("resize", layout);
  layout();
}
