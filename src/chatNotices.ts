import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state, bus } from "./state";
import { toast } from "./ui";

type Kind = "decision" | "finished" | "error";

// One entry per unseen chat, independent of how often its UI renders.
// Native clicks carry a random token, never transcript or workspace data.
export function chatNotices(host: HTMLElement, visibleId: () => string, open: (id: string) => void, changed: () => void) {
  const unread = new Map<string, Kind>();
  const routes = new Map<string, string>();
  const visible = () => !document.hidden && document.hasFocus() && !host.matches(".collapsed,.chat-minimized,.history-open") ? visibleId() : "";
  const enabled = (kind: Kind) => kind === "decision" ? state.settings["ai.notifyOnDecision"] : state.settings["ai.notifyOnFinish"];
  let badge = "0:false";
  let pending = Promise.resolve();
  const sync = () => {
    let modified = unread.delete(visible());
    for (const [id, kind] of unread) if (!enabled(kind)) { unread.delete(id); modified = true; }
    const count = state.settings["ai.taskbarBadge"] ? unread.size : 0;
    const decision = count > 0 && [...unread.values()].includes("decision");
    const next = count + ":" + decision;
    if (badge !== next) {
      badge = next;
      // Serialize native overlay updates so a late count cannot replace a clear.
      pending = pending.then(async () => {
        if (badge !== next) return;
        await invoke("chat_badge", { count, decision });
      }).catch(() => { badge = ""; });
    }
    if (modified) changed();
  };
  const clear = (id: string) => {
    if (unread.delete(id)) { sync(); changed(); }
  };
  const report = (id: string, kind: Kind) => {
    if (visible() === id || !enabled(kind)) { clear(id); return; }
    if (unread.get(id) === kind) return;
    unread.set(id, kind);
    sync();
    changed();
    const token = crypto.randomUUID();
    routes.set(token, id);
    if (routes.size > 24) routes.delete(routes.keys().next().value!);
    const fallback = () => {
      if (unread.get(id) !== kind) return;
      toast(kind === "decision" ? "AI Chat needs your input." : kind === "error" ? "AI Chat stopped with an error." : "AI Chat finished.",
        "info", 8000, { label: "Open chat", run: () => { if (routes.get(token) === id) open(id); } });
    };
    if (state.settings["ai.windowsNotifications"]) {
      void invoke("chat_notify", { kind, token }).catch(fallback);
    }
  };
  void listen<string>("chat-notice-open", ({ payload }) => {
    const id = routes.get(payload);
    if (id) open(id);
  }).catch(() => {});
  window.addEventListener("focus", sync);
  document.addEventListener("visibilitychange", sync);
  new MutationObserver(sync).observe(host, { attributes: true, attributeFilter: ["class"] });
  bus.on("settings", sync);
  return {
    report, clear, sync, kind: (id: string) => unread.get(id),
    reset() { routes.clear(); unread.clear(); sync(); changed(); },
  };
}
