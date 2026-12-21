// Settings view: a real settings page with sections, plus a Usage tab for AI spend.
// The raw settings.json stays available ("Open settings.json" link) for anything the UI doesn't cover.
import { state, updateSetting, Settings } from "./state";
import { h, icon, iconButton, clear, debounce } from "./ui";
import { openFile, openCustomTab } from "./editor";
import { getCredits, getSessionCost, formatCost, allModelInfos, modelStats, ModelStats } from "./ai";
import { THEMES } from "./themes";
import { claudeStatus, setPonytail, headroomStatus } from "./claudeCode";
import { findAgent, openAgentSession, providers } from "./agentTabs";
import { appVersion, checkForUpdates, showPatchNotes, REPO_URL } from "./updates";
import { openUrl } from "@tauri-apps/plugin-opener";

type Section = "usage" | "appearance" | "editor" | "terminal" | "ai" | "discord" | "about";

let host: HTMLElement | null = null;
let bodyEl: HTMLElement | null = null;
let current: Section = "ai";
let credits: { balance: number; used: number } | null = null;
let modelStatsCache: { id: string; s: ModelStats }[] = [];
let usageLoaded = false;
let loadingUsage = false;

/** Builds the settings page once and opens it as an editor tab (reuses the existing tab on repeat opens). */
export async function showSettings(section: Section = "ai") {
  current = section;
  if (!host) {
    host = h("div", { class: "settings-tab" });
  }
  render();
  await openCustomTab({
    id: "kodu-settings",
    title: "Settings",
    icon: "settings-gear",
    el: host,
    onClose: () => { host = null; }, // fresh DOM next open (toggles read live settings)
  });
}

function render() {
  if (!host) return;
  // Sections
  const nav = h("div", { class: "settings-nav" });
  const items: [Section, string, string][] = [
    ["usage", "usage", "Usage & Cost"],
    ["appearance", "symbol-color", "Appearance"],
    ["editor", "edit", "Editor"],
    ["terminal", "terminal", "Terminal"],
    ["ai", "sparkle", "AI"],
    ["discord", "comment-discussion", "Discord"],
    ["about", "info", "About"],
  ];
  for (const [id, ic, label] of items) {
    nav.append(h("button", { class: `settings-nav-item ${current === id ? "active" : ""}`, onclick: () => { current = id; render(); } },
      icon(ic), label));
  }
  clear(host);
  const head = h("div", { class: "view-header" }, h("span", { class: "view-title-text" }, "Settings"), h("span", { class: "spacer" }),
    iconButton("json", "Open settings.json in the editor (full control)", () => void openFile(state.settingsPath)));
  bodyEl = h("div", { class: "settings-body" });
  host.append(head, h("div", { class: "settings-wrap" }, nav, bodyEl));
  switch (current) {
    case "usage": renderUsage(); break;
    case "appearance": renderAppearance(); break;
    case "editor": renderEditor(); break;
    case "terminal": renderTerminal(); break;
    case "ai": renderAI(); break;
    case "discord": renderDiscord(); break;
    case "about": renderAbout(); break;
  }
}

// ---------------- Controls ----------------

function row(label: string, control: HTMLElement, hint?: string) {
  return h("div", { class: "settings-row" },
    h("div", { class: "settings-label" }, h("span", null, label), hint ? h("span", { class: "muted small" }, hint) : null),
    control);
}

function toggle(key: keyof Settings, label: string, hint?: string) {
  const btn = h("button", { class: `switch ${state.settings[key] ? "on" : ""}`, role: "switch", onclick: async () => {
    await updateSetting(key, !state.settings[key] as never);
    btn.classList.toggle("on", !!state.settings[key]);
  } }, h("span", { class: "knob" }));
  return row(label, btn, hint);
}

function textInput(key: keyof Settings, label: string, hint?: string, placeholder = "") {
  const input = h("input", { class: "field", type: "text", value: String(state.settings[key] ?? ""), placeholder });
  const save = debounce(() => void updateSetting(key, input.value as never), 500);
  input.addEventListener("change", save);
  input.addEventListener("blur", () => void updateSetting(key, input.value as never));
  return row(label, input, hint);
}

function numInput(key: keyof Settings, label: string, hint?: string, min = 1, max = 10_000) {
  const input = h("input", { class: "field", type: "number", value: String(state.settings[key] ?? 0), min, max });
  const save = () => { const v = Number(input.value); if (!Number.isNaN(v)) void updateSetting(key, v as never); };
  input.addEventListener("change", save);
  return row(label, input, hint);
}

function select(key: keyof Settings, label: string, options: { value: string; label: string }[], hint?: string) {
  const sel = h("select", { class: "select" });
  for (const o of options) sel.append(h("option", { value: o.value, selected: state.settings[key] === o.value }, o.label));
  sel.addEventListener("change", () => void updateSetting(key, sel.value as never));
  return row(label, sel, hint);
}

// ---------------- Usage & cost ----------------

async function loadUsage(force = false) {
  if (loadingUsage) return;
  if (usageLoaded && !force) return;
  loadingUsage = true;
  usageLoaded = true;
  try {
    credits = await getCredits();
  } catch {
    credits = null; // offline / no key — show "…" and allow a retry next time
    usageLoaded = false;
  } finally {
    loadingUsage = false;
  }
  modelStatsCache = allModelInfos().map((m) => ({ id: m.id, s: modelStats(m.id)! })).filter((x) => x.s);
  render(); // re-render with data
}

function renderUsage() {
  void loadUsage();
  const session = getSessionCost();
  const body = [
    h("div", { class: "usage-cards" },
      card("This session", formatCost(session), "All AI requests since this window was opened"),
      card("Total used (account)", credits ? formatCost(credits.used) : "…", "Lifetime spend through the Vercel AI Gateway"),
      card("Remaining credit", credits ? formatCost(credits.balance) : "…", "Buy more at vercel.com/ai-gateway")),
    h("div", { class: "settings-section-title" }, "Per-model usage", h("span", { class: "muted small" }, "measured from your own requests this install")),
  ];
  const table = h("div", { class: "usage-table" },
    h("div", { class: "usage-row usage-head" },
      h("span", null, "Model"), h("span", null, "Calls"), h("span", null, "Avg TTFT"), h("span", null, "Tok/s"), h("span", null, "Spent")));
  if (!modelStatsCache.length) table.append(h("div", { class: "muted small", style: "padding:8px 4px" }, "No usage recorded yet. Stats build up as you use the AI features."));
  for (const { id, s } of modelStatsCache.sort((a, b) => b.s.cost - a.s.cost)) {
    table.append(h("div", { class: "usage-row" },
      h("span", { class: "usage-model", title: id }, id.split("/").pop() ?? id),
      h("span", null, String(s.calls)),
      h("span", null, s.ttftMs ? `${(s.ttftMs / 1000).toFixed(1)}s` : "—"),
      h("span", null, s.tpsN ? s.tps.toFixed(0) : "—"),
      h("span", null, formatCost(s.cost))));
  }
  body.push(table);
  for (const el of body) bodyEl!.append(el);
}

function card(title: string, value: string, hint: string) {
  return h("div", { class: "usage-card" }, h("div", { class: "muted small" }, title), h("div", { class: "usage-value" }, value), h("div", { class: "muted small" }, hint));
}

// ---------------- Sections ----------------

function renderAppearance() {
  const themeSel = h("select", { class: "select" });
  for (const t of THEMES) themeSel.append(h("option", { value: t.id, selected: state.settings.theme === t.id }, t.name));
  themeSel.addEventListener("change", () => void updateSetting("theme", themeSel.value));
  const opacity = h("input", { class: "field", type: "range", min: "0.3", max: "1", step: "0.05", value: String(state.settings["window.opacity"]) });
  opacity.addEventListener("input", debounce(() => void updateSetting("window.opacity", Number(opacity.value)), 200));
  const effect = h("select", { class: "select" }, ...[
    ["none", "None"], ["blur", "Blur"], ["acrylic", "Acrylic"], ["mica", "Mica (Windows 11)"],
  ].map(([v, l]) => h("option", { value: v, selected: state.settings["window.effect"] === v }, l)));
  effect.addEventListener("change", () => void updateSetting("window.effect", effect.value as never));
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Theme & window"),
    row("Theme", themeSel, "Colors for editor and UI"),
    row("Window opacity", opacity, "0.3 = very see-through"),
    row("Backdrop effect", effect, "Frosted glass behind transparent areas"),
  );
}

function renderEditor() {
  const font = h("input", { class: "field", type: "text", value: state.settings.fontFamily });
  font.addEventListener("change", () => void updateSetting("fontFamily", font.value));
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Font"),
    row("Font family", font),
    numInput("fontSize", "Font size", "px"),
    h("div", { class: "settings-section-title" }, "Behavior"),
    // wordWrap is "off"|"on", not boolean — a toggle would corrupt it (and "off" is truthy).
    select("wordWrap", "Word wrap", [{ value: "off", label: "Off" }, { value: "on", label: "On" }], "wrap long lines"),
    toggle("minimap", "Minimap"),
    toggle("autoSave", "Auto-save", "save 1s after you stop typing"),
    toggle("formatOnSave", "Format on save"),
    toggle("files.trimTrailingWhitespace", "Trim trailing whitespace on save", "removes stray spaces at line ends (skipped in Markdown)"),
    toggle("files.insertFinalNewline", "End files with a newline on save"),
    h("div", { class: "settings-section-title" }, "Explorer"),
    toggle("explorer.autoReveal", "Follow the active file", "selects the open file in the explorer and expands its folders"),
  );
}

function renderTerminal() {
  const profile = select("terminal.defaultProfile", "Default profile", [
    { value: "powershell", label: "PowerShell" }, { value: "pwsh", label: "PowerShell Core" },
    { value: "cmd", label: "Command Prompt" }, { value: "gitbash", label: "Git Bash" }, { value: "wsl", label: "WSL" },
  ]);
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Terminal"),
    profile,
    numInput("terminal.fontSize", "Font size", "px", 8, 32),
  );
}

function renderAI() {
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Provider tabs"),
    h("div", { class: "muted small" }, "Open a folder, then launch a tab to sign in. Each provider manages its own account, tools and permissions. No Kodu gateway key is required."),
  );
  for (const id of ["codex", "claude", "gemini"] as const) {
    const { name, setup } = providers[id];
    const status = h("span", { class: "muted small" }, "Checking…");
    const launch = h("button", { class: "btn small", onclick: () => void openAgentSession(id) }, "New tab");
    const controls = h("div", { class: "provider-controls" }, status,
      h("button", { class: "btn small", onclick: () => void openUrl(setup) }, "Setup guide"), launch);
    const key = id === "claude" ? "claudeCode.path" : `${id}.path` as const;
    const path = textInput(key, "Executable path", "Leave blank for automatic detection", "Automatic");
    const check = async () => {
      const cli = await (id === "claude" ? claudeStatus(true) : findAgent(id)).catch(() => null);
      status.textContent = cli?.path ? "Installed" : "Not found";
      status.title = cli?.path ?? "Install the CLI or specify its executable path";
    };
    path.querySelector("input")!.addEventListener("blur", check);
    void check();
    bodyEl!.append(row(name, controls, id === "gemini" ? "Antigravity CLI or Gemini CLI" : undefined),
      h("details", null, h("summary", { class: "muted small" }, `${name} path`), path));
  }
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Models", h("span", { class: "muted small" }, "per task — or pick per chat in the model browser")),
    textInput("ai.chatModel", "Agent / Ask model", "full model id, e.g. openai/gpt-5-mini"),
    textInput("ai.planModel", "Plan model", "empty = Agent model"),
    textInput("ai.editModel", "Inline edit & summaries", "Ctrl+K edits, commit messages, chat compaction"),
    textInput("ai.autocompleteModel", "Autocomplete model"),
    textInput("ai.subagentModel", "Sub-agent model", "empty = the current chat's model"),
    h("div", { class: "settings-section-title" }, "Agent behavior"),
    numInput("ai.maxSteps", "Step budget", "tool-call cycles before the budget auto-extends", 5, 200),
    numInput("ai.maxStepsCeiling", "Step ceiling", "hard cap the budget may extend to", 10, 1000),
    toggle("ai.autoApproveCommands", "Auto-approve commands", "or allowlist per repo from the approval dialog"),
    h("div", { class: "settings-section-title" }, "Context & compaction"),
    toggle("ai.autoSummarize", "Auto-summarize old turns"),
    toggle("ai.promptCaching", "Prompt caching", "reuses the unchanged prompt prefix between agent steps (much cheaper input on Claude)"),
    numInput("ai.contextMaxTokens", "Max prompt tokens", "compact once a request would exceed this, even on 1M-token models", 8000, 1000000),
    (() => {
      // The setting is a 0–1 fraction; a percent input is friendlier and avoids
      // the invalid min/max range a raw fraction input would need.
      const pct = h("input", { class: "field", type: "number", min: "30", max: "95", step: "5", value: String(Math.round((state.settings["ai.contextReserve"] ?? 0.6) * 100)) });
      pct.addEventListener("change", () => {
        const v = Number(pct.value);
        if (!Number.isNaN(v)) void updateSetting("ai.contextReserve", Math.min(0.95, Math.max(0.3, v / 100)) as never);
      });
      return row("Context reserve", pct, "% of the model's context window usable for history (30–95)");
    })(),
    h("div", { class: "settings-section-title" }, "Codebase index"),
    toggle("ai.indexEnabled", "Auto-update index on file changes", "semantic search for the agent; embeddings cost tokens"),
    textInput("ai.indexModel", "Embedding model"),
    h("div", { class: "settings-section-title" }, "Autocomplete"),
    toggle("ai.autocomplete", "Enable ghost-text suggestions"),
  );
  renderClaudeCode();
}

/** Claude Code backend: CLI status plus the token optimizations (index over MCP, Headroom, Ponytail). */
function renderClaudeCode() {
  const headroomState = h("span", { class: "muted small" }, "");
  const refreshHeadroom = () => {
    if (!state.settings["claudeCode.headroom"]) { headroomState.textContent = "off"; return; }
    void headroomStatus().then((ok) => { headroomState.textContent = ok ? "proxy running" : "starts with the next Claude Code turn"; });
  };
  refreshHeadroom();
  const headroomBtn = h("button", { class: `switch ${state.settings["claudeCode.headroom"] ? "on" : ""}`, role: "switch", onclick: async () => {
    await updateSetting("claudeCode.headroom", !state.settings["claudeCode.headroom"]);
    headroomBtn.classList.toggle("on", state.settings["claudeCode.headroom"]);
    refreshHeadroom();
  } }, h("span", { class: "knob" }));
  const ponyBtn = h("button", { class: `switch ${state.settings["claudeCode.ponytail"] ? "on" : ""}`, role: "switch", onclick: async () => {
    ponyBtn.setAttribute("disabled", "");
    await setPonytail(!state.settings["claudeCode.ponytail"]);
    ponyBtn.removeAttribute("disabled");
    ponyBtn.classList.toggle("on", state.settings["claudeCode.ponytail"]);
  } }, h("span", { class: "knob" }));
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Claude Code"),
    toggle("claudeCode.codebaseSearch", "Codebase index over MCP", "gives Claude Code Kodu's semantic codebase_search (needs a built index) instead of many Grep/Read calls"),
    row("Headroom compression", h("div", { class: "row-inline" }, headroomState, headroomBtn), "routes requests through a local Headroom proxy that compresses tool output; needs pip install \"headroom-ai[proxy]\""),
    numInput("claudeCode.headroomPort", "Headroom port", undefined, 1024, 65535),
    row("Ponytail plugin", ponyBtn, "installs the Ponytail plugin into Claude Code so it writes no more code than needed"),
    select("claudeCode.ponytailMode", "Ponytail level", [
      { value: "lite", label: "Lite: suggests simpler options" },
      { value: "full", label: "Full (default)" },
      { value: "ultra", label: "Ultra: aggressive YAGNI" },
    ]),
  );
}

function renderDiscord() {
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Discord presence", h("span", { class: "muted small" }, "needs the Discord desktop app running")),
    toggle("discord.presence", "Show Discord presence", "shows what you're working on on your Discord profile"),
    textInput("discord.clientId", "Discord client ID", "Application ID from discord.com/developers. For icons, upload the PNGs in assets/discord under Rich Presence → Art Assets"),
    h("div", { class: "settings-section-title" }, "What to show"),
    toggle("discord.showRepository", "Show repository name", "e.g. \"Working on Kodu\""),
    toggle("discord.showFile", "Show file name", "e.g. \"Editing agent.ts\""),
    toggle("discord.showLine", "Show line number", "e.g. \"line 42\" — the cursor's line in the active file"),
    toggle("discord.showAiStatus", "Show AI activity", "e.g. \"AI is working\" while the agent runs"),
  );
}

// ---------------- About & updates ----------------

function renderAbout() {
  const versionEl = h("span", { class: "about-version" }, "…");
  void appVersion().then((v) => { versionEl.textContent = v; });
  const status = h("span", { class: "muted small" });
  const checkBtn = h("button", { class: "btn small" }, icon("refresh"), " Check for updates");
  checkBtn.onclick = async () => {
    checkBtn.disabled = true;
    status.textContent = "Checking…";
    const r = await checkForUpdates(true);
    status.textContent = r.kind === "available" ? `Version ${r.version} is available.` : r.kind === "error" ? "Couldn't reach GitHub." : "You're up to date.";
    checkBtn.disabled = false;
  };
  bodyEl!.append(
    h("div", { class: "settings-section-title" }, "Kodu"),
    row("Version", versionEl, import.meta.env.DEV ? "development build" : "installed build"),
    row("Patch notes", h("button", { class: "btn small", onclick: () => void showPatchNotes() }, icon("history"), " Open patch notes"), "what changed in each release"),
    row("Source code", h("button", { class: "btn small", onclick: () => void openUrl(REPO_URL) }, icon("github"), " GitHub"), REPO_URL.replace("https://", "")),
    h("div", { class: "settings-section-title" }, "Updates"),
    row("Check now", h("div", { class: "about-check" }, checkBtn, status)),
    toggle("updates.autoCheck", "Check automatically", "on startup and every 6 hours; you choose when to install"),
  );
}
