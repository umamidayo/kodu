import { bus, state } from "./state";
import { backend, providerName, providers } from "./providers";
import { cachedQuota, checkingQuota, percentLeft, readQuota, type Quota } from "./providerQuota";
import { chatPopover } from "./chatWindow";
import { h, icon } from "./ui";

export function chatQuota(host: HTMLElement, currentModel: () => string, openClaude: () => void) {
  const trigger = h("button", { class: "quota-button" });
  const heading = h("strong");
  const detail = h("div", { class: "quota-detail", role: "status" });
  const stamp = h("span", { class: "muted" });
  const action = h("button", { class: "btn small", onclick: () => update(true) });
  const open = h("button", { class: "btn small", onclick: () => { close(); openClaude(); } }, "Open CLI");
  const footer = h("div", { class: "quota-footer" }, stamp, action);
  const panel = h("div", { class: "chat-popup quota-popup" }, heading, detail, footer);
  const { group, close } = chatPopover(trigger, panel, () => update());
  let balance: Quota | undefined;
  let checkingBalance = false;
  let expiry: number | undefined;

  function update(force = false) {
    window.clearTimeout(expiry);
    if (document.hidden || host.matches(".collapsed,.chat-minimized,.history-open")) {
      close();
      return;
    }
    const provider = backend(currentModel());
    const name = providerName(provider);
    const blocked = provider === "gateway" && !state.settings["ai.gatewayEnabled"] ||
      state.settings["ai.planOnly"] && (provider === "gateway" || provider === "gemini");
    let q: Quota | undefined;
    let label = "Usage";
    let refresh = false;
    let checking = false;
    if (blocked) {
      label = "Off";
      q = { detail: name + " is disabled in Settings → AI." };
    } else if (provider === "codex" || provider === "gemini" || provider === "claude") {
      const path = state.settings[providers[provider].path] ?? "";
      q = cachedQuota(provider, path);
      refresh = true;
      // Claude's print-mode /usage command is opt-in. Ordinary turns can also
      // supply plan windows, so opening chat never needs to start Claude.
      if (provider !== "claude" || force) void readQuota(provider, path, force);
      checking = checkingQuota(provider);
      if (q?.warning) label = q.warning;
      if (q?.reset && q.reset - Date.now() < 2_147_483_647) {
        // Expire a stale percentage without launching a CLI on a timer.
        expiry = window.setTimeout(() => {
          trigger.replaceChildren(icon("dashboard"), "Usage");
          trigger.title = name + " · Check current quota";
          trigger.setAttribute("aria-label", trigger.title);
          detail.textContent = "A quota window has reset. Refresh for current usage.";
          stamp.textContent = "";
        }, q.reset - Date.now());
      }
    } else if (provider === "gateway") {
      refresh = true;
      q = balance;
      if (force) {
        checkingBalance = true;
        bus.emit("ai-cost");
      }
      checking = checkingBalance;
      label = balance?.detail ?? "Balance";
    } else {
      label = "Local";
      q = { detail: "Kodu has no account quota to report for this local model." };
    }
    if (!q && checking) label = "Checking…";
    const left = q?.remaining;
    const bar = left === undefined ? icon("dashboard") : h("span", { class: "quota-bar" },
      h("span", { style: "width:" + left + "%;background:var(--" + (left <= 10 ? "git-c" : left <= 25 ? "git-m" : "git-u") + ")" }));
    trigger.replaceChildren(bar, left === undefined ? label : percentLeft(left) + " left");
    heading.textContent = name + (provider === "gateway" ? " balance" : " usage");
    detail.textContent = q?.detail ?? (checking ? "Checking…" : provider === "claude"
      ? "Check limits runs Claude Code’s /usage command to read your plan limits and reset times."
      : "Refresh to check your balance.");
    stamp.textContent = q?.checked ? "Checked " + new Date(q.checked).toLocaleTimeString() : "";
    trigger.title = [heading.textContent, detail.textContent, stamp.textContent].filter(Boolean).join("\n");
    trigger.setAttribute("aria-label", trigger.title);
    if (provider === "claude" && left === undefined) footer.append(open);
    else open.remove();
    action.hidden = !refresh;
    action.disabled = checking;
    action.textContent = checking ? "Checking…" : provider === "claude" && !q ? "Check limits" : "Refresh";
  }

  bus.on("provider-quota", provider => {
    if (provider === backend(currentModel())) update();
  });
  bus.on("ai-balance", value => {
    checkingBalance = false;
    balance = { detail: typeof value === "number" && Number.isFinite(value) ? "$" + value.toFixed(2) : "Unavailable", checked: Date.now() };
    if (backend(currentModel()) === "gateway") update();
  });
  const sync = () => update();
  new MutationObserver(sync).observe(host, { attributes: true, attributeFilter: ["class"] });
  document.addEventListener("visibilitychange", sync);
  return { group, sync };
}
