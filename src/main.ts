import "./styles.css";
import { openAgentSession, addSelectionToClaude, inAgentTerm, providers, type Provider } from "./agentTabs";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { fs, normalize, samePath, join } from "./api";
import { state, bus, store, loadSettings, updateSetting } from "./state";
import { h, icon, makeSash, toast, inputBox, confirmBox } from "./ui";
import * as ed from "./editor";
import { initExplorer, setRoot as setExplorerRoot, reveal } from "./explorer";
import { initSearch, focusSearch } from "./search";
import { initGit, refreshGit, gitState, commit, sync, checkoutBranch, generateMessage, focusCommitInput } from "./git";
import { initTerminal, onPanelShown, newTerminal, killAllTerminals, shellProfiles } from "./terminal";
import { initAgent, focusChat, newChat, onRootChanged, selectModel, acceptAll, rejectAll, isChatFocused, currentChatModel, isSessionAllowAll, setSessionAllowAll, sendChatToCLI, queueProblemFix } from "./agent";
import { initPreview, openPreview, reloadPreview, closePreview } from "./preview";
import { openMarkdownPreview, isMarkdown } from "./mdPreview";
import { shortName } from "./modelPicker";
import { initAutocomplete, inlineEdit, autocompleteStatus } from "./aiEditor";
import { initProblemFixes, showProblems, type FixProblem } from "./problems";
import { initMergeConflicts } from "./mergeConflicts";
import { buildIndex, clearIndex, indexStatus, indexProgress, initIndexer } from "./indexer";
import { initPresence } from "./presence";
import { initNavigation, goBack, goForward } from "./navigation";
import { indentLabel, eolLabel, languageLabel, pickIndentation, pickEol, pickLanguage } from "./editorStatus";
import { initUpdates, checkForUpdates, showPatchNotes } from "./updates";
import { initOnboarding, showGetStarted } from "./onboarding";
import { initStallLog } from "./stallLog";
import { showSettings } from "./settingsView";
import { registerCommand, runCommand, showCommandPalette, quickOpen, invalidateFileCache, pick } from "./palette";
import { initMenubar } from "./menubar";
import { initDnd } from "./dnd";
import { applyTheme, applyWindowEffect, currentTheme } from "./themes";
import { showAppearance } from "./appearance";
import { getCredits, getSessionCost, onCost, formatCost, hasKey, setKey, loadModels } from "./ai";

const t0 = performance.now();

// ---------------- Layout ----------------

type View = "explorer" | "search" | "git";
const layout = store.get("layout", { sidebar: 260, chat: 400, panel: 260, sidebarOpen: true, chatOpen: true, panelOpen: false, view: "explorer" as View });

const app = document.getElementById("app")!;
const activity = h("div", { class: "activity" });
const sidebar = h("div", { class: "sidebar" });
const views: Record<View, HTMLElement> = { explorer: h("div", { class: "view" }), search: h("div", { class: "view" }), git: h("div", { class: "view" }) };
sidebar.append(...Object.values(views));
const center = h("div", { class: "center" });
const editorHost = h("div", { class: "editor-host" });
const panel = h("div", { class: "panel" });
const panelSash = h("div", { class: "sash sash-y" });
center.append(editorHost, panelSash, panel);
const chat = h("div", { class: "chat" });
const leftSash = h("div", { class: "sash sash-x" });
const rightSash = h("div", { class: "sash sash-x" });
const statusbar = h("div", { class: "statusbar" });
const menubarHost = h("div", { class: "menubar-host" });
app.append(menubarHost, activity, sidebar, leftSash, center, rightSash, chat, statusbar);

function applyLayout() {
  app.style.setProperty("--sidebar-w", layout.sidebarOpen ? `${layout.sidebar}px` : "0px");
  app.style.setProperty("--chat-w", "0px");
  center.style.setProperty("--panel-h", layout.panelOpen ? `${layout.panel}px` : "0px");
  sidebar.classList.toggle("collapsed", !layout.sidebarOpen);
  chat.classList.toggle("collapsed", !layout.chatOpen);
  panel.classList.toggle("collapsed", !layout.panelOpen);
  leftSash.classList.toggle("hidden", !layout.sidebarOpen);
  rightSash.classList.add("hidden");
  panelSash.classList.toggle("hidden", !layout.panelOpen);
  for (const [name, el] of Object.entries(views)) el.classList.toggle("hidden", name !== layout.view);
  activity.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => b.classList.toggle("active", layout.sidebarOpen && b.dataset.view === layout.view));
  activity.querySelector(".act-chat")?.classList.toggle("active", layout.chatOpen);
  store.set("layout", layout);
}

makeSash(leftSash, "x", () => layout.sidebar, (s, d) => { layout.sidebar = Math.max(170, Math.min(600, s + d)); applyLayout(); });

makeSash(panelSash, "y", () => layout.panel, (s, d) => { layout.panel = Math.max(100, Math.min(window.innerHeight - 200, s - d)); applyLayout(); });

function showView(v: View) {
  if (layout.view === v && layout.sidebarOpen) return;
  layout.view = v;
  layout.sidebarOpen = true;
  applyLayout();
}

function toggleView(v: View) {
  if (layout.view === v && layout.sidebarOpen) layout.sidebarOpen = false;
  else { layout.view = v; layout.sidebarOpen = true; }
  applyLayout();
}

function togglePanel(force?: boolean) {
  layout.panelOpen = force ?? !layout.panelOpen;
  applyLayout();
  if (layout.panelOpen) onPanelShown();
  else ed.focusEditor();
}

function toggleChat(force?: boolean, attachSelection = true) {
  layout.chatOpen = force ?? !layout.chatOpen;
  applyLayout();
  if (layout.chatOpen) focusChat(attachSelection);
  else ed.focusEditor();
}

const actButton = (view: View, ic: string, title: string) =>
  h("button", { class: "act", "data-view": view, title, onclick: () => toggleView(view) }, icon(ic), view === "git" ? h("span", { class: "act-badge hidden" }) : null);
activity.append(
  actButton("explorer", "files", "Explorer (Ctrl+Shift+E)"),
  actButton("search", "search", "Search (Ctrl+Shift+F)"),
  actButton("git", "source-control", "Source Control (Ctrl+Shift+G)"),
  h("div", { class: "spacer" }),
  h("button", { class: "act act-chat", title: "AI Chat (Ctrl+L)", onclick: () => toggleChat() }, icon("sparkle")),
  h("button", { class: "act", title: "Theme & Transparency", onclick: () => showAppearance() }, icon("symbol-color")),
  h("button", { class: "act", title: "Settings (Ctrl+,)", onclick: () => openSettings() }, icon("settings-gear")),
);

// ---------------- Status bar ----------------

const sbBranch = h("button", { class: "sb-item", title: "Checkout branch", onclick: () => checkoutBranch() });
const sbSync = h("button", { class: "sb-item", title: "Synchronize changes", onclick: () => sync("sync") });
const fixProblem: FixProblem = (text, ctx) => {
  toggleChat(true, false);
  queueProblemFix(text, ctx);
};
const sbProblems = h("button", { class: "sb-item", title: "Problems in open files (click to review, Fix with AI)", onclick: () => showProblems(fixProblem) });
const sbPos = h("button", { class: "sb-item", title: "Go to line (Ctrl+G)", onclick: () => ed.runEditorAction("editor.action.gotoLine") });
const sbIndent = h("button", { class: "sb-item", title: "Indentation (click to change or convert)", onclick: () => void pickIndentation().then(renderStatus) });
const sbEol = h("button", { class: "sb-item", title: "Line endings (click to change)", onclick: () => void pickEol().then(renderStatus) });
const sbLang = h("button", { class: "sb-item", title: "Language mode (click to change)", onclick: () => void pickLanguage().then(renderStatus) });
const sbAuto = h("button", { class: "sb-item", onclick: () => toggleAutocomplete() });
const sbModel = h("button", { class: "sb-item", title: "Model for the current chat mode (click to compare and change)", onclick: () => selectModel() });
const sbCost = h("button", { class: "sb-item", title: "AI spend this session / Vercel AI Gateway credit balance", onclick: () => refreshCredits(true) });
const sbIndex = h("button", { class: "sb-item hidden", title: "Codebase index (semantic search for the agent)", onclick: () => runCommand("index.menu") });
const sbAllowAll = h("button", { class: "sb-item", title: "Agent command approvals: click to toggle auto-approve for this session (the agent runs commands without asking)", onclick: () => { setSessionAllowAll(!isSessionAllowAll()); renderStatus(); if (isSessionAllowAll()) toast("Agent commands will run without approval this session.", "info", 3000); } });
const sbBoot = h("span", { class: "sb-item muted" });
statusbar.append(sbBranch, sbSync, sbProblems, h("span", { class: "spacer" }), sbBoot, sbPos, sbIndent, sbEol, sbLang, sbAuto, sbModel, sbIndex, sbAllowAll, sbCost);

let credits: { balance: number; used: number } | null = null;
async function refreshCredits(notify = false) {
  credits = await getCredits();
  bus.emit("ai-balance", credits?.balance);
  renderStatus();
  if (notify && credits) toast(`Vercel AI Gateway balance: $${credits.balance.toFixed(2)} (used $${credits.used.toFixed(2)} total). This session: ${formatCost(getSessionCost())}.`);
}

function renderStatus() {
  const repo = gitState.isRepo;
  sbBranch.classList.toggle("hidden", !repo);
  sbBranch.replaceChildren(icon("git-branch"), ` ${gitState.branch}`);
  sbSync.classList.toggle("hidden", !repo || !gitState.upstream);
  sbSync.replaceChildren(icon("sync"), gitState.behind || gitState.ahead ? ` ${gitState.behind}↓ ${gitState.ahead}↑` : "");
  const badge = activity.querySelector(".act-badge") as HTMLElement;
  const n = gitState.staged.length + gitState.unstaged.length + gitState.conflicts.length;
  badge.textContent = n > 99 ? "99+" : String(n);
  badge.classList.toggle("hidden", !n);

  const markers = ed.monaco.editor.getModelMarkers({});
  const errors = markers.filter((m) => m.severity === ed.monaco.MarkerSeverity.Error).length;
  const warnings = markers.filter((m) => m.severity === ed.monaco.MarkerSeverity.Warning).length;
  sbProblems.replaceChildren(icon("error"), ` ${errors} `, icon("warning"), ` ${warnings}`);

  const af = ed.activeFile();
  sbPos.classList.toggle("hidden", !af);
  for (const el of [sbLang, sbIndent, sbEol]) el.classList.toggle("hidden", !af);
  if (af) {
    const p = ed.editor.getPosition();
    const sel = ed.editor.getSelection();
    const selLen = sel && !sel.isEmpty() ? af.model.getValueLengthInRange(sel) : 0;
    sbPos.textContent = `Ln ${p?.lineNumber ?? 1}, Col ${p?.column ?? 1}${selLen ? ` (${selLen} selected)` : ""}`;
    sbLang.textContent = languageLabel(af.path, af.model);
    sbIndent.textContent = indentLabel(af.model);
    sbEol.textContent = eolLabel(af.model);
  }
  sbAllowAll.replaceChildren(icon(isSessionAllowAll() ? "check-all" : "shield"), isSessionAllowAll() ? " Auto" : " Approve");
  sbAllowAll.classList.toggle("sb-on", isSessionAllowAll());
    const st = autocompleteStatus();
  sbAuto.replaceChildren(icon(st === "loading" ? "loading" : state.settings["ai.autocomplete"] ? "sparkle-filled" : "sparkle", st === "loading" ? "codicon-modifier-spin" : ""), state.settings["ai.autocomplete"] ? " Tab" : " Tab off");  sbAuto.title = `AI autocomplete ${state.settings["ai.autocomplete"] ? "on" : "off"} (${state.settings["ai.autocompleteModel"]}) — click to toggle${st === "error" ? "\nLast request failed" : ""}`;
  sbAuto.classList.toggle("warn", st === "error");
  sbModel.replaceChildren(icon("hubot"), ` ${shortName(currentChatModel())}`);
  sbCost.classList.toggle("hidden", !state.settings["ai.gatewayEnabled"]);
  sbCost.replaceChildren(icon("credit-card"), ` Vercel ${formatCost(getSessionCost())}${credits ? ` · $${credits.balance.toFixed(2)} left` : ""}`);
  renderIndexStatus();
}

function renderIndexStatus() {
  const prog = indexProgress();
  sbIndex.classList.toggle("hidden", !state.root);
  if (!state.root) return;
  if (prog && !prog.finished) {
    sbIndex.replaceChildren(icon("database", "codicon-modifier-spin"), ` Indexing ${prog.total ? `${Math.min(prog.done, prog.total)}/${prog.total}` : "…"}`);
    sbIndex.title = "Building the codebase index (click to cancel)";
    return;
  }
  void indexStatus().then((s) => {
    if (!s) {
      sbIndex.replaceChildren(icon("database"), " Index off");
      sbIndex.title = "No codebase index — run \"Index: Build\" to embed the workspace for semantic search";
      return;
    }
    sbIndex.replaceChildren(icon("database"), ` ${s.chunks}`);
    sbIndex.title = `Codebase index: ${s.chunks} chunks over ${s.files} files (${s.model})`;
  });
}

// ---------------- Workspace ----------------

async function openRoot(path: string) {
  path = normalize(path);
  if (!(await fs.exists(path))) {
    toast(`Folder not found: ${path}`, "error");
    store.set("recent", store.get<string[]>("recent", []).filter((r) => !samePath(r, path)));
    return;
  }
  if (ed.hasDirtyFiles() && !(await confirmBox("You have unsaved changes. Switch folders anyway? Unsaved changes will be lost.", "Discard & Switch", true))) return;
  ed.persistSession();
  state.root = path;
  store.set("lastRoot", path);
  store.set("recent", [path, ...store.get<string[]>("recent", []).filter((r) => !samePath(r, path))].slice(0, 12));
  invalidateFileCache();
  await ed.resetForNewRoot();
  await setExplorerRoot(path);
  await ed.restoreSession();
  onRootChanged();
  void invoke("watch_root", { root: path }).catch((e) => console.warn("watch failed", e));
  void refreshGit();
  await killAllTerminals();
  if (layout.panelOpen) onPanelShown();
}

/** Previews the open HTML file, else the workspace's index.html, else asks for a URL. */
async function openPreviewForCurrent() {
  const af = ed.activeFile();
  if (af && isMarkdown(af.path)) return openMarkdownPreview(af.path);
  if (af && /\.html?$/i.test(af.path)) return openPreview(af.path);
  if (state.root && (await fs.exists(join(state.root, "index.html")))) return openPreview(join(state.root, "index.html"));
  if (state.root && (await fs.exists(join(state.root, "public", "index.html")))) return openPreview(join(state.root, "public", "index.html"));
  runCommand("preview.url");
}

async function openFolderDialog() {
  const dir = await openDialog({ directory: true, multiple: false, title: "Open Folder", defaultPath: state.root ?? undefined });
  if (typeof dir === "string") await openRoot(dir);
}

async function closeFolder() {
  if (ed.hasDirtyFiles() && !(await confirmBox("You have unsaved changes. Close the folder anyway?", "Discard & Close", true))) return;
  ed.persistSession();
  state.root = null;
  store.set("lastRoot", null);
  await ed.resetForNewRoot();
  await setExplorerRoot(null);
  onRootChanged();
  void refreshGit();
}

async function openSettings() {
  await showSettings();
}

async function newFile() {
  if (!state.root) return openFolderDialog();
  const name = await inputBox({ title: "New file (relative to the workspace)", placeholder: "src/new-file.ts" });
  if (!name) return;
  const path = join(state.root, ...name.split(/[\\/]/));
  if (!(await fs.exists(path))) await fs.writeFile(path, "");
  await ed.openFile(path);
  void reveal(path);
}

async function toggleAutocomplete() {
  await updateSetting("ai.autocomplete", !state.settings["ai.autocomplete"]);
  toast(`AI autocomplete ${state.settings["ai.autocomplete"] ? "enabled" : "disabled"}`, "info", 1500);
}

async function setApiKey() {
  const key = await inputBox({ title: "Vercel AI Gateway API key (stored in %APPDATA%\\Kodu\\gateway.key)", password: true, placeholder: "vck_…" });
  if (!key) return;
  await setKey(key);
  if (!state.settings["ai.gatewayEnabled"]) return toast("Key saved. Enable Vercel Gateway in Settings → AI to use it.");
  await loadModels();
  await refreshCredits(true);
}

function zoom(delta: number) {
  void updateSetting("fontSize", delta === 0 ? 14 : Math.max(8, Math.min(32, state.settings.fontSize + delta)));
}

// ---------------- Commands & keybindings ----------------

const C = (id: string, label: string, run: () => unknown, keybinding?: string) => registerCommand({ id, label, keybinding, run: () => void run() });
C("file.openFolder", "File: Open Folder…", openFolderDialog, "Ctrl+O");
C("file.newWindow", "File: New Window", () => invoke("new_window", { folder: null }).catch((e) => toast(String(e), "error")), "Ctrl+Shift+N");
C("file.openFolderNewWindow", "File: Open Folder in New Window…", async () => {
  const dir = await openDialog({ directory: true, multiple: false, title: "Open Folder in New Window", defaultPath: state.root ?? undefined });
  if (typeof dir === "string") await invoke("new_window", { folder: dir }).catch((e) => toast(String(e), "error"));
});
C("preview.open", "Preview: Open Preview", () => openPreviewForCurrent(), "Ctrl+Shift+V");
C("preview.url", "Preview: Open URL…", async () => {
  const url = await inputBox({ title: "URL to preview (local dev servers get a console)", value: "http://localhost:5173" });
  if (url) await openPreview(url.trim());
});
C("preview.reload", "Preview: Reload", () => reloadPreview(true));
C("preview.close", "Preview: Close", () => closePreview());
C("file.closeFolder", "File: Close Folder", closeFolder);
C("file.new", "File: New File…", newFile, "Ctrl+N");
C("file.save", "File: Save", () => ed.saveActive(), "Ctrl+S");
C("file.saveAll", "File: Save All", () => ed.saveAll(), "Ctrl+Alt+S");
C("file.close", "View: Close Editor", () => ed.closeActive(), "Ctrl+W");
C("file.closeAll", "View: Close All Editors", () => ed.closeAll(), "Ctrl+Shift+W");
C("file.quickOpen", "Go to File…", quickOpen, "Ctrl+P");
C("view.sidebar", "View: Toggle Sidebar", () => { layout.sidebarOpen = !layout.sidebarOpen; applyLayout(); }, "Ctrl+B");
C("view.explorer", "View: Show Explorer", () => showView("explorer"), "Ctrl+Shift+E");
C("view.search", "Search: Find in Files", () => focusSearch(ed.activeFile()?.selection && !ed.activeFile()!.selection!.isEmpty() ? ed.activeFile()!.model.getValueInRange(ed.activeFile()!.selection!) : undefined), "Ctrl+Shift+F");
C("view.git", "View: Show Source Control", () => showView("git"), "Ctrl+Shift+G");
C("view.terminal", "View: Toggle Terminal", () => togglePanel(), "Ctrl+`");
C("terminal.new", "Terminal: New Terminal", () => newTerminal(), "Ctrl+Shift+`");
C("view.chat", "AI: Toggle Chat", () => (layout.chatOpen && isChatFocused() ? toggleChat(false) : toggleChat(true)), "Ctrl+L");
C("view.wordWrap", "View: Toggle Word Wrap", () => updateSetting("wordWrap", state.settings.wordWrap === "on" ? "off" : "on"), "Alt+Z");
C("view.minimap", "View: Toggle Minimap", () => updateSetting("minimap", !state.settings.minimap));
C("view.theme", "Preferences: Color Theme & Transparency…", () => showAppearance());
C("view.toggleLight", "Preferences: Toggle Light/Dark Theme", () => updateSetting("theme", currentTheme().type === "dark" ? "kodu-light" : "kodu-dark"));
C("view.transparency", "Preferences: Toggle Transparency", async () => {
  const solid = state.settings["window.opacity"] >= 1;
  await updateSetting("window.opacity", solid ? 0.82 : 1);
  if (solid && state.settings["window.effect"] === "none") await updateSetting("window.effect", "blur");
});
C("view.zoomIn", "View: Zoom In", () => zoom(1), "Ctrl+=");
C("view.zoomOut", "View: Zoom Out", () => zoom(-1), "Ctrl+-");
C("view.zoomReset", "View: Reset Zoom", () => zoom(0), "Ctrl+0");
C("view.nextTab", "View: Next Editor", () => ed.cycleTab(1), "Ctrl+Tab");
C("view.prevTab", "View: Previous Editor", () => ed.cycleTab(-1), "Ctrl+Shift+Tab");
C("editor.format", "Format Document", () => ed.runEditorAction("editor.action.formatDocument"), "Shift+Alt+F");
C("editor.gotoLine", "Go to Line…", () => ed.runEditorAction("editor.action.gotoLine"), "Ctrl+G");
C("editor.symbol", "Go to Symbol in Editor…", () => ed.runEditorAction("editor.action.quickOutline"), "Ctrl+Shift+O");
C("editor.rename", "Rename Symbol", () => ed.runEditorAction("editor.action.rename"), "F2");
C("editor.definition", "Go to Definition", () => ed.runEditorAction("editor.action.revealDefinition"), "F12");
C("editor.references", "Find All References", () => ed.runEditorAction("editor.action.goToReferences"), "Shift+F12");
C("editor.toggleComment", "Toggle Line Comment", () => ed.runEditorAction("editor.action.commentLine"), "Ctrl+/");
C("editor.formatOnSave", "Preferences: Toggle Format on Save", () => updateSetting("formatOnSave", !state.settings.formatOnSave));
C("editor.autoSave", "Preferences: Toggle Auto Save", () => updateSetting("autoSave", !state.settings.autoSave));
C("prefs.settings", "Preferences: Open Settings (Ctrl+,)", openSettings, "Ctrl+,");
C("prefs.settingsJson", "Preferences: Open settings.json (Advanced)", () => ed.openFile(state.settingsPath));
C("ai.inlineEdit", "AI: Inline Edit / Generate", () => inlineEdit(), "Ctrl+K");
C("ai.newCLI", "AI: New CLI Tab…", async () => {
  const items = (Object.keys(providers) as Provider[]).map(id => ({
    id, label: providers[id].name, icon: "terminal", description: id === "gemini" ? "Antigravity or Gemini CLI" : undefined,
  }));
  const chosen = await pick(items, { placeholder: "Choose a CLI for the new tab" });
  if (chosen) await openAgentSession(chosen.id);
});
C("ai.sendChatToCLI", "AI: Send Chat to CLI…", sendChatToCLI);
C("codex.new", "AI: New Codex Tab", () => openAgentSession("codex"));
C("claude.new", "AI: New Claude Code Tab", () => openAgentSession("claude"), "Ctrl+Alt+C");
C("gemini.new", "AI: New Gemini Tab", () => openAgentSession("gemini"));
C("ai.providers", "AI: Providers & Settings…", () => showSettings("ai"));
C("claude.continue", "Claude Code: Continue Last Session", () => openAgentSession("claude", ["--continue"]));
C("claude.resume", "Claude Code: Resume a Session…", () => openAgentSession("claude", ["--resume"]));
C("claude.addSelection", "Claude Code: Add File / Selection to Prompt", () => void addSelectionToClaude(), "Ctrl+Alt+K");
C("ai.newChat", "AI: New Chat", () => { toggleChat(true); newChat(); }, "Ctrl+Shift+L");
C("ai.model", "AI: Browse & Compare Models…", () => selectModel());
C("ai.autocomplete", "AI: Toggle Autocomplete", toggleAutocomplete);
C("ai.autocompleteModel", "AI: Set Autocomplete Model…", () => showSettings("ai"));
C("ai.editModel", "AI: Set Inline Edit / Commit Message Model…", () => showSettings("ai"));
C("ai.acceptAll", "AI: Accept All Agent Changes", () => acceptAll());
C("ai.rejectAll", "AI: Reject All Agent Changes", () => rejectAll());
C("ai.autoApprove", "AI: Toggle Auto-Approve Agent Commands", async () => { await updateSetting("ai.autoApproveCommands", !state.settings["ai.autoApproveCommands"]); toast(`Agent commands ${state.settings["ai.autoApproveCommands"] ? "run without asking" : "require approval"}`); });
C("ai.allowlist", "AI: Manage Command Allowlist…", async () => {
  if (!state.root) return toast("Open a folder first.", "error");
  const list = store.get<string[]>(`allow:${state.root.toLowerCase()}`, []);
  const items = [
    ...list.map((entry, i) => ({ label: entry, description: "allowed without asking", icon: "pass", id: i })),
    { label: "Add a command to the allowlist…", icon: "add", id: -1 },
  ];
  if (!list.length) items.splice(0, 0, { label: "Nothing allowed yet — pick \"Always allow this\" on an agent command", description: "", icon: "info", id: -2 });
  const chosen = await pick(items, { placeholder: "Commands the agent may run without approval in this workspace" });
  if (chosen === null || chosen === undefined) return;
  if (chosen.id === -1) {
    const cmd = await inputBox({ title: "Command prefix to always allow (e.g. \"npm test\")", placeholder: "npm test" });
    if (cmd?.trim()) {
      list.push(cmd.trim().toLowerCase() + "*");
      store.set(`allow:${state.root.toLowerCase()}`, list);
      toast("Added to the allowlist.", "success");
    }
  } else if (typeof chosen.id === "number" && chosen.id >= 0) {
    list.splice(chosen.id, 1);
    store.set(`allow:${state.root.toLowerCase()}`, list);
    toast("Removed from the allowlist.", "success");
  }
});
C("index.build", "Index: Build / Update Codebase Index", async () => {
  if (!state.root) return toast("Open a folder first.", "error");
  const st = await indexStatus();
  const model = state.settings["ai.indexModel"];
  const billing = model.startsWith("ollama/") ? "Uses local Ollama." : "Vercel Gateway charges may apply.";
  if (st && !(await confirmBox(`Update the codebase index (${st.chunks} chunks, ${st.files} files) with ${model}? ${billing}`, "Build", true))) return;
  void buildIndex().catch(() => {});
});
C("index.clear", "Index: Clear Codebase Index", async () => {
  if (!state.root) return;
  if (!(await confirmBox("Delete the codebase index for this workspace?", "Delete", true))) return;
  await clearIndex();
  toast("Index cleared.", "success");
});
C("index.toggle", "Index: Toggle Auto-Update Index on File Changes", async () => {
  await updateSetting("ai.indexEnabled", !state.settings["ai.indexEnabled"]);
  toast(`Index auto-update ${state.settings["ai.indexEnabled"] ? "on" : "off"}`);
});
C("index.menu", "Index: Show Index Status…", async () => {
  const st = await indexStatus();
  const items = [
    { label: st ? `Indexed: ${st.chunks} chunks, ${st.files} files (${st.model.split("/").pop()})` : "No index built for this workspace", icon: "database", id: "s" },
    { label: "Build / update index", icon: "refresh", id: "b" },
    { label: "Toggle auto-update on file changes", description: state.settings["ai.indexEnabled"] ? "on" : "off", icon: "sync", id: "t" },
    { label: "Clear index", icon: "trash", id: "c" },
  ];
  const chosen = await pick(items, { placeholder: "Codebase index" });
  if (!chosen) return;
  if (chosen.id === "b") void buildIndex().catch(() => {});
  else if (chosen.id === "c") { await clearIndex(); toast("Index cleared.", "success"); }
  else if (chosen.id === "t") await updateSetting("ai.indexEnabled", !state.settings["ai.indexEnabled"]);
});
C("ai.credits", "AI: Show Credit Balance", () => refreshCredits(true));
C("ai.key", "AI: Set API Key…", setApiKey);
C("git.commit", "Git: Commit", () => commit());
C("git.commitPush", "Git: Commit & Push", () => commit(true));
C("git.pull", "Git: Pull", () => sync("pull"));
C("git.push", "Git: Push", () => sync("push"));
C("git.fetch", "Git: Fetch", () => sync("fetch"));
C("git.sync", "Git: Sync", () => sync("sync"));
C("git.checkout", "Git: Checkout Branch…", checkoutBranch);
C("git.message", "Git: Generate Commit Message with AI", () => { focusCommitInput(); void generateMessage(); });
C("git.refresh", "Git: Refresh", refreshGit);
C("dev.reload", "Developer: Reload Window", () => location.reload());
C("file.openRecent", "File: Open Recent…", openRecent);
C("file.exit", "File: Exit", () => getCurrentWindow().close());
C("help.about", "Help: About Kodu", () => showSettings("about"));
C("nav.back", "Go: Back", () => goBack(), "Alt+Left");
C("nav.forward", "Go: Forward", () => goForward(), "Alt+Right");
C("editor.reopenClosed", "View: Reopen Closed Editor", () => ed.reopenClosed(), "Ctrl+Shift+T");
C("explorer.revealActive", "File: Reveal Active File in Explorer", () => { const af = ed.activeFile(); if (af) void reveal(af.path); });
for (let n = 1; n <= 9; n++) C(`view.tab${n}`, n === 9 ? "View: Open Last Editor" : `View: Open Editor ${n}`, () => ed.activateTabAt(n), `Alt+${n}`);
C("help.getStarted", "Help: Get Started", () => showGetStarted());
if (import.meta.env.DEV) {
  // Test onboarding without touching the real key: pretend none is set, then reload into a first run.
  C("dev.simulateFirstRun", "Developer: Simulate First Run (pretend no AI key)", () => {
    store.set("dev:simulateNoKey", true);
    store.set("onboarded", false);
    location.reload();
  });
  C("dev.endFirstRun", "Developer: End First-Run Simulation", () => {
    store.set("dev:simulateNoKey", false);
    location.reload();
  });
}
C("help.patchNotes", "Help: Patch Notes", () => showPatchNotes());
C("help.checkUpdates", "Help: Check for Updates…", () => checkForUpdates(true));
bus.on("get-started", () => void showGetStarted());
bus.on("ai-key-changed", () => void refreshCredits(true));
C("help.shortcuts", "Help: Keyboard Shortcuts", () => showCommandPalette());

// Edit commands apply to a focused text field if there is one, otherwise to the editor.
function editCommand(id: string, label: string, monacoId: string, domCommand: string | null, keybinding?: string) {
  C(id, label, async () => {
    const el = document.activeElement as HTMLElement | null;
    if (domCommand && el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
      if (domCommand === "paste") document.execCommand("insertText", false, await navigator.clipboard.readText());
      else document.execCommand(domCommand);
    } else ed.triggerEditor(monacoId);
  }, keybinding);
}
editCommand("edit.undo", "Edit: Undo", "undo", "undo", "Ctrl+Z");
editCommand("edit.redo", "Edit: Redo", "redo", "redo", "Ctrl+Y");
editCommand("edit.cut", "Edit: Cut", "editor.action.clipboardCutAction", "cut", "Ctrl+X");
editCommand("edit.copy", "Edit: Copy", "editor.action.clipboardCopyAction", "copy", "Ctrl+C");
editCommand("edit.paste", "Edit: Paste", "editor.action.clipboardPasteAction", "paste", "Ctrl+V");
editCommand("edit.find", "Edit: Find", "actions.find", null, "Ctrl+F");
editCommand("edit.replace", "Edit: Replace", "editor.action.startFindReplaceAction", null, "Ctrl+H");
editCommand("sel.all", "Selection: Select All", "editor.action.selectAll", "selectAll", "Ctrl+A");
editCommand("sel.expand", "Selection: Expand Selection", "editor.action.smartSelect.expand", null, "Shift+Alt+→");
editCommand("sel.shrink", "Selection: Shrink Selection", "editor.action.smartSelect.shrink", null, "Shift+Alt+←");
editCommand("sel.copyUp", "Selection: Copy Line Up", "editor.action.copyLinesUpAction", null, "Shift+Alt+↑");
editCommand("sel.copyDown", "Selection: Copy Line Down", "editor.action.copyLinesDownAction", null, "Shift+Alt+↓");
editCommand("sel.moveUp", "Selection: Move Line Up", "editor.action.moveLinesUpAction", null, "Alt+↑");
editCommand("sel.moveDown", "Selection: Move Line Down", "editor.action.moveLinesDownAction", null, "Alt+↓");
editCommand("sel.cursorAbove", "Selection: Add Cursor Above", "editor.action.insertCursorAbove", null, "Ctrl+Alt+↑");
editCommand("sel.cursorBelow", "Selection: Add Cursor Below", "editor.action.insertCursorBelow", null, "Ctrl+Alt+↓");
editCommand("sel.nextMatch", "Selection: Add Next Occurrence", "editor.action.addSelectionToNextFindMatch", null, "Ctrl+D");
editCommand("sel.allMatches", "Selection: Select All Occurrences", "editor.action.selectHighlights", null, "Ctrl+Shift+L");

async function openRecent() {
  const items = store.get<string[]>("recent", []).map((p) => ({ label: p.split("\\").pop() ?? p, description: p, icon: "folder", path: p }));
  if (!items.length) return toast("No recent folders yet.");
  const chosen = await pick(items, { placeholder: "Open a recent folder" });
  if (chosen) await openRoot(chosen.path);
}

initMenubar(menubarHost, [
  { label: "File", items: () => ["file.new", "file.newWindow", "-", "file.openFolder", "file.openFolderNewWindow", "file.openRecent", "-", "file.save", "file.saveAll", "editor.autoSave", "-", "prefs.settings", "ai.key", "-", "file.close", "file.closeAll", "editor.reopenClosed", "file.closeFolder", "-", "file.exit"] },
  { label: "Edit", items: () => ["edit.undo", "edit.redo", "-", "edit.cut", "edit.copy", "edit.paste", "-", "edit.find", "edit.replace", "view.search", "-", "editor.toggleComment", "editor.format", "editor.formatOnSave"] },
  { label: "Selection", items: () => ["sel.all", "sel.expand", "sel.shrink", "-", "sel.copyUp", "sel.copyDown", "sel.moveUp", "sel.moveDown", "-", "sel.cursorAbove", "sel.cursorBelow", "sel.nextMatch", "sel.allMatches"] },
  { label: "View", items: () => [{ label: "Command Palette…", keybinding: "Ctrl+Shift+P", run: () => void showCommandPalette() }, "-", "view.explorer", "view.search", "view.git", "view.chat", "view.terminal", "-", "preview.open", "preview.url", "-", "view.sidebar", "view.wordWrap", "view.minimap", "-", "view.theme", "view.toggleLight", "view.transparency", "-", "view.zoomIn", "view.zoomOut", "view.zoomReset"] },
  { label: "Go", items: () => ["nav.back", "nav.forward", "-", "file.quickOpen", "editor.gotoLine", "editor.symbol", "-", "editor.definition", "editor.references", "editor.rename", "-", "view.nextTab", "view.prevTab", "explorer.revealActive"] },
  { label: "Terminal", items: () => ["view.terminal", "terminal.new", "-", ...shellProfiles().map((p) => `terminal.new.${p.id}`)] },
  { label: "AI", items: () => ["view.chat", "ai.newChat", "ai.inlineEdit", "-", "ai.newCLI", "ai.sendChatToCLI", "-", "ai.model", "ai.providers"] },
  { label: "Git", items: () => ["git.commit", "git.commitPush", "git.message", "-", "git.pull", "git.push", "git.sync", "git.fetch", "-", "git.checkout", "git.refresh"] },
  { label: "Help", items: () => ["help.getStarted", "help.shortcuts", "help.patchNotes", "help.checkUpdates", "help.about", "-", "dev.reload", "dev.revealSettingsFolder"] },
]);
C("dev.revealSettingsFolder", "Developer: Copy Settings Folder Path", async () => { await navigator.clipboard.writeText(await fs.configDir()); toast("Copied settings folder path"); });

const keymap: Record<string, string> = {
  "ctrl+o": "file.openFolder", "ctrl+n": "file.new", "ctrl+shift+n": "file.newWindow", "ctrl+shift+v": "preview.open", "ctrl+s": "file.save", "ctrl+alt+s": "file.saveAll", "ctrl+w": "file.close", "ctrl+shift+w": "file.closeAll",
  "ctrl+p": "file.quickOpen", "ctrl+shift+p": "__palette", f1: "__palette", "ctrl+b": "view.sidebar", "ctrl+shift+e": "view.explorer", "ctrl+shift+f": "view.search",
  "ctrl+shift+g": "view.git", "ctrl+`": "view.terminal", "ctrl+shift+`": "terminal.new", "ctrl+l": "view.chat", "ctrl+i": "view.chat", "ctrl+shift+l": "ai.newChat",
  "alt+z": "view.wordWrap", "ctrl+=": "view.zoomIn", "ctrl+-": "view.zoomOut", "ctrl+0": "view.zoomReset", "ctrl+tab": "view.nextTab", "ctrl+shift+tab": "view.prevTab",
  "ctrl+pagedown": "view.nextTab", "alt+arrowleft": "nav.back", "alt+arrowright": "nav.forward", "ctrl+shift+t": "editor.reopenClosed",
  "alt+1": "view.tab1", "alt+2": "view.tab2", "alt+3": "view.tab3", "alt+4": "view.tab4", "alt+5": "view.tab5", "alt+6": "view.tab6", "alt+7": "view.tab7", "alt+8": "view.tab8", "alt+9": "view.tab9", "ctrl+pageup": "view.prevTab", "ctrl+,": "prefs.settings", "ctrl+k": "ai.inlineEdit", "ctrl+alt+c": "claude.new", "ctrl+alt+k": "claude.addSelection",
};

function keyId(e: KeyboardEvent) {
  let key = e.key.toLowerCase();
  if (e.code === "Backquote") key = "`";
  if (e.code === "Equal") key = "=";
  if (e.code === "Minus") key = "-";
  return `${e.ctrlKey || e.metaKey ? "ctrl+" : ""}${e.shiftKey ? "shift+" : ""}${e.altKey ? "alt+" : ""}${key}`;
}

/** Kodu shortcuts that still work while a provider session has focus. */
const AGENT_PASSTHROUGH = new Set(["ctrl+shift+p", "ctrl+p", "ctrl+`", "ctrl+,", "ctrl+tab", "ctrl+shift+tab", "ctrl+alt+c", "ctrl+shift+e", "ctrl+shift+f", "ctrl+shift+g", "f1"]);

window.addEventListener("keydown", (e) => {
  // Escape always closes the topmost modal overlay — a safety valve so a broken
  // close path can never permanently block the UI (as happened once when a
  // stuck overlay covered the whole app).
  if (e.key === "Escape" && document.querySelector(".overlay")) {
    const top = [...document.querySelectorAll(".overlay")].at(-1)!;
    top.remove();
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (document.querySelector(".overlay")) return; // modal dialogs handle their own keys
  const id = keyId(e);
  // Let each interactive CLI handle its own key bindings.
  if (inAgentTerm(e.target) && !AGENT_PASSTHROUGH.has(id)) return;
  // Block browser reload / find / print shortcuts that don't make sense in an editor.
  if (["f5", "ctrl+r", "ctrl+shift+r", "ctrl+f5", "ctrl+u", "ctrl+j"].includes(id)) { e.preventDefault(); return; }
  if (id === "ctrl+f" && !(e.target as HTMLElement).closest(".monaco-editor")) { e.preventDefault(); return; }
  // In text fields Ctrl+Shift+V is "paste as plain text", not the preview shortcut.
  if (id === "ctrl+shift+v" && (e.target as HTMLElement).matches("input, textarea")) return;
  // Ctrl+K inline edit only applies inside the code editor.
  if (id === "ctrl+k" && !(e.target as HTMLElement).closest(".editor-surface")) return;
  // Alt+arrows / Alt+digits mean word-jumps and escape sequences in shells and text fields.
  if (/^alt\+(arrow|\d)/.test(id) && (e.target as HTMLElement).closest(".xterm, input, textarea")) return;
  const cmd = keymap[id];
  if (!cmd) return;
  e.preventDefault();
  e.stopPropagation();
  if (cmd === "__palette") void showCommandPalette();
  else runCommand(cmd);
}, true);

document.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("input, textarea, .monaco-editor, .xterm")) e.preventDefault();
});

// ---------------- Wiring ----------------

bus.on("shell-profiles", () => {
  for (const p of shellProfiles()) C(`terminal.new.${p.id}`, `Terminal: New ${p.name}`, () => newTerminal(undefined, p.id));
});
bus.on("open-folder", () => void openFolderDialog());
bus.on("open-path", (p) => void ed.openFile(p as string));
bus.on("preview-open", (spec) => void (isMarkdown(spec as string) ? openMarkdownPreview(spec as string) : openPreview(spec as string)));
bus.on("chat-mode", renderStatus);
bus.on("open-root", (p) => void openRoot(p as string));
bus.on("show-view", (v) => showView(v as View));
bus.on("toggle-panel", (v) => togglePanel(v as boolean | undefined));
bus.on("toggle-chat", (v) => toggleChat(v as boolean | undefined));
bus.on("git-branch", renderStatus);
bus.on("cursor", renderStatus);
bus.on("selection", renderStatus);
bus.on("active-editor", renderStatus);
let appliedEffect = "";
bus.on("settings", () => {
  applyTheme();
  if (appliedEffect !== state.settings["window.effect"]) {
    appliedEffect = state.settings["window.effect"];
    void applyWindowEffect().then((err) => err && toast(`Window effect "${appliedEffect}" isn't supported here: ${err}`, "error"));
  }
  renderStatus();
});
bus.on("autocomplete-status", renderStatus);
bus.on("ai-cost", () => void refreshCredits());
onCost(renderStatus);

async function boot() {
  await loadSettings();
  ed.initEditor(editorHost);
  bus.emit("settings"); // applies theme, transparency and window effect now that Monaco exists
  initExplorer(views.explorer);
  initSearch(views.search);
  initGit(views.git);
  initTerminal(panel);
  initAgent(chat);
  initProblemFixes(fixProblem);
  initAutocomplete();
  initPreview();
  initDnd();
  initMergeConflicts();
  initIndexer();
  initPresence();
  initNavigation();
  initStallLog();
  initUpdates();
  applyLayout();
  ed.monaco.editor.onDidChangeMarkers(() => renderStatus());

  // Combine queued watcher events on resume without delaying continuous writes indefinitely.
  const pendingPaths = new Set<string>();
  let gitChanged = false;
  let flushTimer: number | undefined;
  await listen<{ paths: string[]; git: boolean }>("fs-changed", ({ payload }) => {
    for (const path of payload.paths) pendingPaths.add(path);
    gitChanged ||= payload.git;
    if (flushTimer !== undefined) return;
    flushTimer = window.setTimeout(() => {
      flushTimer = undefined;
      const change = { paths: [...pendingPaths], git: gitChanged };
      pendingPaths.clear();
      gitChanged = false;
      bus.emit("fs-changed", change);
      if (change.paths.length) void ed.reloadFromDisk(change.paths);
    }, 100);
  });

  const win = getCurrentWindow();
  await win.onCloseRequested(async (e) => {
    if (ed.hasDirtyFiles() && !(await confirmBox("You have unsaved changes. Quit anyway?", "Quit", true))) e.preventDefault();
    else ed.persistSession();
  });

  // A plain "New Window" starts empty instead of reopening the last folder.
  const fresh = await invoke<boolean>("is_new_window");
  const last = (await invoke<string | null>("launch_path")) ?? (fresh ? null : store.get<string | null>("lastRoot", null));
  if (last) await openRoot(last);
  else { await setExplorerRoot(null); onRootChanged(); }

  const bootMs = Math.round(performance.now() - t0);
  sbBoot.textContent = `⚡ ${bootMs} ms`;
  sbBoot.title = "Time from page load to ready";
  renderStatus();

  // Network work after first paint.
  void (async () => {
    if (!state.settings["ai.gatewayEnabled"] || !(await hasKey())) {
      await initOnboarding();
      return;
    }
    store.set("onboarded", true);
    await loadModels();
    await refreshCredits();
  })();
}

void boot().catch((err) => {
  console.error(err);
  toast(`Startup error: ${err}`, "error");
});
