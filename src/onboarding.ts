// "Get Started": a step-by-step setup wizard for new installs, written for people who are new to
// coding or mostly build by chatting with AI. Plain language, every term explained, safe defaults.
// Kodu brings no keys of its own: each user adds their own AI Gateway key here
// (stored in %APPDATA%\Kodu\gateway.key, never in a project or repo).
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { state, store, bus, updateSetting, updateSettings, Settings } from "./state";
import { cliIds, preset, providers } from "./providers";
import { h, icon, clear } from "./ui";
import { openCustomTab, closeCustomTab } from "./editor";
import { hasKey, setKey, getCredits, loadModels, formatCost, modelInfo } from "./ai";
import { THEMES, Theme } from "./themes";
import { estimateCost } from "./modelPicker";
import { showPatchNotes } from "./updates";
import { koduMark } from "./icons";

const TAB_ID = "kodu-get-started";
const GATEWAY_URL = "https://vercel.com/ai-gateway";
const DISCORD_DEV_URL = "https://discord.com/developers/applications";

interface Step {
  id: string;
  label: string;
  render: () => HTMLElement;
  /** Shown as a secondary "Skip" button; the step can be left without finishing it. */
  optional?: boolean;
  /** Next stays disabled until this returns true (optional steps can still be skipped). */
  ready?: () => boolean;
  nextLabel?: string;
}

let host: HTMLElement | null = null;
let index = 0;
let keyOk = false;
let balance: number | null = null;

// ---------------- Building blocks ----------------

const page = (eyebrow: string, title: string, lead: string, ...body: (HTMLElement | null)[]) =>
  h("div", { class: "ob-page" },
    h("div", { class: "ob-eyebrow" }, eyebrow),
    h("h1", { class: "ob-title" }, title),
    h("p", { class: "ob-lead" }, lead),
    ...body);

const tile = (ic: string, title: string, text: string) =>
  h("div", { class: "ob-tile" }, h("div", { class: "ob-tile-icon" }, icon(ic)), h("div", { class: "ob-tile-title" }, title), h("div", { class: "ob-tile-text" }, text));

const qa = (ic: string, q: string, a: (HTMLElement | string)[]) =>
  h("div", { class: "ob-qa" }, h("div", { class: "ob-qa-icon" }, icon(ic)), h("div", null, h("div", { class: "ob-qa-q" }, q), h("div", { class: "ob-qa-a" }, ...a)));

const link = (text: string, run: () => void) => h("a", { class: "link", onclick: run }, text);
const kbd = (k: string) => h("kbd", null, k);

function switchRow(key: keyof Settings, title: string, hint: string, onChange?: () => void) {
  const btn = h("button", { class: `switch ${state.settings[key] ? "on" : ""}`, role: "switch", onclick: async () => {
    await updateSetting(key, !state.settings[key] as never);
    btn.classList.toggle("on", !!state.settings[key]);
    onChange?.();
  } }, h("span", { class: "knob" }));
  return h("div", { class: "ob-switch" }, h("div", null, h("div", { class: "ob-switch-title" }, title), h("div", { class: "muted small" }, hint)), btn);
}

// ---------------- Steps ----------------

function welcome() {
  return page("Welcome", "Let's get you building.",
    "Kodu is a code editor with an AI teammate built in. Describe what you want, like \"make a to-do app\" or \"why is this button broken?\", and the AI writes, explains and fixes the code with you.",
    h("div", { class: "ob-tiles" },
      tile("comment-discussion", "Chat to build", "Ask for features in plain English. The AI edits your files and shows you every change."),
      tile("sparkle", "Smart suggestions", "As you type, gray text suggests what comes next. Press Tab to accept it."),
      tile("discard", "Undo anything", "Every AI change can be reviewed, rejected, or rolled back with one click.")),
    h("p", { class: "ob-note" }, icon("clock"), " Setup takes about 3 minutes. You can change everything later in Settings."));
}

function howItWorks() {
  const node = (ic: string, label: string, sub: string, accent = false) =>
    h("div", { class: `ob-flow-node ${accent ? "accent" : ""}` }, icon(ic), h("div", null, h("div", { class: "ob-flow-label" }, label), h("div", { class: "muted small" }, sub)));
  const arrow = () => h("div", { class: "ob-flow-arrow" }, icon("arrow-right"));
  return page("How it works", "Where the AI comes from",
    "Use your signed-in coding tools, a local Ollama model or the optional Vercel Gateway. Choose a provider for each feature in Settings → AI.",
    h("div", { class: "ob-flow" },
      node("account", "You", "type a request"), arrow(),
      node("code", "Kodu", "adds your code as context", true), arrow(),
      node("cloud", "Provider", "your account or PC"), arrow(),
      node("hubot", "AI models", "GPT, Claude, Gemini…")),
    h("div", { class: "ob-qas" },
      qa("key", "What's an API key?", ["A secret password that lets Kodu use AI on your account. Treat it like a password: never paste it into code, chats, screenshots or GitHub."]),
      qa("credit-card", "What does it cost?", ["CLI requests use the account configured in that tool. Check your plan and API billing. Vercel charges per use when enabled."]),
      qa("hubot", "What's a model?", ["The AI \"brain\" that answers. Some are fast and cheap, others smarter but pricier. You'll pick one in two steps."])));
}

function connect() {
  const input = h("input", { class: "field ob-key-input", type: "password", placeholder: "Paste your key here (starts with vck_)", autocomplete: "off", spellcheck: false });
  const eye = h("button", { class: "btn ob-eye", title: "Show or hide the key", onclick: () => {
    input.type = input.type === "password" ? "text" : "password";
    clear(eye); eye.append(icon(input.type === "password" ? "eye" : "eye-closed"));
  } }, icon("eye"));
  const status = h("div", { class: "ob-status" });
  const showStatus = (kind: "ok" | "error" | "busy" | "", text: string) => {
    status.className = `ob-status ${kind}`;
    clear(status);
    if (kind) status.append(icon(kind === "ok" ? "pass-filled" : kind === "error" ? "error" : "loading"), h("span", null, text));
  };
  const connectBtn = h("button", { class: "btn primary" }, "Connect");
  const doConnect = async () => {
    if (state.settings["ai.planOnly"]) return showStatus("error", "Plan login protection is enabled in Settings → AI.");
    const k = input.value.trim();
    if (!k) return showStatus("error", "Paste your key first.");
    connectBtn.disabled = true;
    showStatus("busy", "Checking your key with Vercel…");
    await setKey(k);
    const wasEnabled = state.settings["ai.gatewayEnabled"];
    await updateSetting("ai.gatewayEnabled", true);
    store.set("dev:simulateNoKey", false); // a saved key ends a simulated first run
    const credits = await getCredits();
    connectBtn.disabled = false;
    if (!credits && !wasEnabled) await updateSetting("ai.gatewayEnabled", false);
    if (credits) {
      keyOk = true;
      balance = credits.balance;
      input.value = "";
      void loadModels();
      bus.emit("ai-key-changed");
      render();
    } else {
      showStatus("error", k.startsWith("vck_")
        ? "Vercel didn't accept that key. Check that you copied all of it, or try again when you're online."
        : "Vercel didn't accept that key. AI Gateway keys start with vck_. Make sure you copied a Gateway key, not a different Vercel token.");
    }
  };
  connectBtn.onclick = () => void doConnect();
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.stopPropagation(); void doConnect(); } });

  const connected = h("div", { class: "ob-connected" },
    h("div", { class: "ob-connected-icon" }, icon("pass-filled")),
    h("div", null,
      h("div", { class: "ob-connected-title" }, "You're connected"),
      h("div", { class: "muted" }, balance !== null ? `Credit balance: ${formatCost(balance)}` : "Your AI key is set up."),
      h("div", { class: "small" }, link("Use a different key", () => { keyOk = false; render(); }))));

  return page("Optional · Vercel", "Connect Vercel AI Gateway",
    "Skip this step for Codex, Claude Code, Gemini or Ollama. Connecting enables the pay-per-use Gateway.",
    keyOk ? connected : h("div", { class: "ob-howto" },
      h("ol", { class: "ob-list" },
        h("li", null, h("b", null, "Open the Vercel AI Gateway"), " and sign in or create a free account. ",
          h("button", { class: "btn small", onclick: () => void openUrl(GATEWAY_URL) }, icon("link-external"), " Open Vercel")),
        h("li", null, h("b", null, "Create an API key."), " In AI Gateway, open ", h("i", null, "API Keys"), " and click ", h("i", null, "Create key"), "."),
        h("li", null, h("b", null, "Copy the key and paste it below."), " You'll only see it once on Vercel, so paste it now.")),
      h("div", { class: "ob-key-row" }, input, eye, connectBtn),
      status),
    h("div", { class: "ob-callout" }, icon("lock"),
      h("span", null, "Your key stays on this PC (in ", h("code", null, "%APPDATA%\\Kodu"), "). Kodu never puts it in your projects, so it can't end up on GitHub by accident.")));
}

interface Preset { id: string; title: string; badge: string; text: string; chat: string; autocomplete: string; edit: string }
const PRESETS: Preset[] = [
  { id: "starter", title: "Starter", badge: "Works with free credits", text: "Fast and inexpensive. Great for learning, small projects and quick questions.",
    chat: "openai/gpt-5-mini", autocomplete: "mistral/codestral", edit: "openai/gpt-5-mini" },
  { id: "power", title: "Power", badge: "Needs paid credits", text: "Much better at building whole features and fixing tricky bugs. A few dollars of credit goes a long way.",
    chat: "anthropic/claude-sonnet-5.5", autocomplete: "mistral/codestral", edit: "openai/gpt-5-mini" },
];

function models() {
  if (!state.settings["ai.gatewayEnabled"]) {
    return page("AI provider", "Choose your coding tool",
      "Install the CLI and sign in through AI → New CLI Tab. Change individual features or select Ollama in Settings → AI.",
      h("div", { class: "ob-choices" }, ...cliIds.map(id =>
        h("button", { disabled: state.settings["ai.planOnly"] && id === "gemini",
          class: "ob-choice" + (state.settings["ai.chatModel"] === preset(id)["ai.chatModel"] ? " selected" : ""),
          onclick: async () => { await updateSettings(preset(id)); render(); } },
          h("div", { class: "ob-choice-title" }, providers[id].name),
          h("div", { class: "ob-choice-text" }, "Use for chat, edits, summaries and Git")))));
  }
  const current = PRESETS.find((p) => state.settings["ai.chatModel"] === p.chat)?.id ?? "custom";
  const cost = (id: string) => {
    const m = modelInfo(id);
    return m ? `about ${formatCost(estimateCost(m, "agent"))} per message` : "";
  };
  const cards = h("div", { class: "ob-choices" }, ...PRESETS.map((p) =>
    h("button", { class: `ob-choice ${current === p.id ? "selected" : ""}`, onclick: async () => {
      await updateSettings({ "ai.chatModel": p.chat, "ai.planModel": "", "ai.askModel": "",
        "ai.autocompleteModel": p.autocomplete, "ai.editModel": p.edit,
        "ai.commitModel": p.edit, "ai.summaryModel": p.edit, "ai.mergeModel": p.edit });
      render();
    } },
      h("div", { class: "ob-choice-head" }, h("span", { class: "ob-choice-title" }, p.title), h("span", { class: "ob-badge" }, p.badge),
        h("span", { class: "ob-radio" }, current === p.id ? icon("pass-filled") : icon("circle-large-outline"))),
      h("div", { class: "ob-choice-text" }, p.text),
      h("div", { class: "muted small" }, [modelInfo(p.chat)?.name ?? p.chat.split("/")[1], cost(p.chat)].filter(Boolean).join(" · ")))));
  return page("Step 2 · Model", "Pick your AI",
    "Choose a starting point. You can switch any time from the model name under the chat box.",
    cards,
    current === "custom" ? h("p", { class: "ob-note" }, icon("info"), ` You're using a custom model (${state.settings["ai.chatModel"]}). Pick a preset to replace it, or keep it.`) : null,
    h("p", { class: "ob-note" }, icon("lightbulb"), " Not sure? Start with ", h("b", null, "Starter"), ". If the AI gets stuck on something, try Power for that task."));
}

function safety() {
  const mode = (ic: string, name: string, text: string) =>
    h("div", { class: "ob-mode" }, h("div", { class: "ob-mode-name" }, icon(ic), name), h("div", { class: "muted small" }, text));
  return page("Step 3 · Safety", "You stay in control",
    "The AI can edit files and run commands, so Kodu adds safety nets. Here's how they work.",
    h("div", { class: "ob-modes" },
      mode("question", "Ask", "Answers questions and explains code. It never changes anything."),
      mode("checklist", "Plan", "Researches first and proposes a step-by-step plan for you to approve."),
      mode("hubot", "Agent", "Does the work: edits files and runs commands.")),
    h("p", { class: "ob-note" }, icon("keyboard"), " Switch modes with ", kbd("Shift+Tab"), " in the chat box."),
    h("div", { class: "ob-qas" },
      qa("diff", "Review every change", ["Edited files appear in a review bar. Review changes inline or switch to side-by-side view, then keep or reject each file."]),
      qa("history", "Checkpoints", ["Each message you send gets a ", h("b", null, "Restore"), " button that rolls your files back to before the AI touched them."]),
      qa("terminal", "Commands need your OK", ["Before the AI runs a terminal command (like installing a package), Kodu asks you: Run, Skip, or Always allow."])),
    switchRow("ai.autoApproveCommands", "Let the AI run commands without asking", "Recommended: keep this off while you're learning. You can allow specific commands per project instead."));
}

function themeCard(t: Theme) {
  const sel = state.settings.theme === t.id;
  const sx = t.syntax ?? {};
  const line = (w: number, c = t.fg) => h("span", { class: "ob-theme-line", style: `width:${w}%;background:${c}` });
  return h("button", { class: `ob-theme ${sel ? "selected" : ""}`, title: t.name, onclick: async () => { await updateSetting("theme", t.id); render(); } },
    h("div", { class: "ob-theme-preview", style: `background:${t.editor}` },
      h("div", { class: "ob-theme-side", style: `background:${t.side}` }, h("span", { class: "ob-theme-dot", style: `background:${t.accent}` })),
      h("div", { class: "ob-theme-code" },
        line(55, sx.keyword ?? t.accent), line(80, sx.string), line(40, sx.function), line(65, sx.type))),
    h("div", { class: "ob-theme-name" }, sel ? icon("check") : null, t.name));
}

function look() {
  const size = h("span", { class: "ob-size-value" }, `${state.settings.fontSize}px`);
  const setSize = async (d: number) => {
    await updateSetting("fontSize", Math.max(10, Math.min(24, state.settings.fontSize + d)));
    size.textContent = `${state.settings.fontSize}px`;
  };
  return page("Step 4 · Look", "Make it yours",
    "Pick a color theme. It changes the whole app right away, so try a few.",
    h("div", { class: "ob-themes" }, ...THEMES.map(themeCard)),
    h("div", { class: "ob-switch" },
      h("div", null, h("div", { class: "ob-switch-title" }, "Code text size"), h("div", { class: "muted small" }, "Zoom any time with Ctrl+= and Ctrl+-")),
      h("div", { class: "ob-stepper" },
        h("button", { class: "btn", onclick: () => void setSize(-1) }, icon("remove")), size,
        h("button", { class: "btn", onclick: () => void setSize(1) }, icon("add")))));
}

function extras() {
  const clientId = h("input", { class: "field", type: "text", placeholder: "Discord Application ID (numbers only)", value: state.settings["discord.clientId"] });
  clientId.addEventListener("change", () => void updateSetting("discord.clientId", clientId.value.trim()));
  const discordBox = h("div", { class: `ob-sub ${state.settings["discord.presence"] ? "" : "hidden"}` },
    h("ol", { class: "ob-list small" },
      h("li", null, "Create an application on the ", link("Discord Developer Portal", () => void openUrl(DISCORD_DEV_URL)), "."),
      h("li", null, "Optional: upload Kodu's icons (", h("code", null, "assets/discord"), " in the Kodu repo) under Rich Presence → Art Assets."),
      h("li", null, "Copy the Application ID and paste it here:")),
    clientId);
  return page("Step 5 · Extras", "A couple of extras",
    "Both are optional. Change them later in Settings.",
    switchRow("updates.autoCheck", "Automatic updates", "Kodu checks for new versions and asks before installing. You'll never be interrupted mid-task."),
    switchRow("discord.presence", "Show what you're building on Discord", "Your Discord profile shows the language and file you're working in. You choose what's shown.",
      () => discordBox.classList.toggle("hidden", !state.settings["discord.presence"])),
    discordBox);
}

const PROMPTS = [
  "Build a simple landing page for a coffee shop with HTML and CSS",
  "Explain what this project does and how its files fit together",
  "Add a dark mode toggle to this page",
  "I'm getting an error. Find out why and fix it:",
];

function start() {
  const pickFolder = async (title: string) => {
    const dir = await openDialog({ directory: true, multiple: false, title });
    if (typeof dir !== "string") return;
    finish();
    bus.emit("open-root", dir);
  };
  return page("All set", "You're ready to build",
    "Kodu works on a folder. That folder is your project, and its files show up in the sidebar on the left.",
    h("div", { class: "ob-start" },
      h("button", { class: "ob-start-btn", onclick: () => void pickFolder("Open a project folder") },
        icon("folder-opened"), h("div", null, h("div", { class: "ob-start-title" }, "Open a project"), h("div", { class: "muted small" }, "Something you already have"))),
      h("button", { class: "ob-start-btn", onclick: () => void pickFolder("Pick or create an empty folder for your new project") },
        icon("new-folder"), h("div", null, h("div", { class: "ob-start-title" }, "Start something new"), h("div", { class: "muted small" }, "Make an empty folder, then ask the AI to build")))),
    h("div", { class: "ob-section-title" }, "Things to try in the chat (", kbd("Ctrl+L"), ")"),
    h("div", { class: "ob-prompts" }, ...PROMPTS.map((p) =>
      h("button", { class: "ob-prompt", title: state.root ? "Put this in the chat box" : "Open a folder first", disabled: !state.root,
        onclick: () => { finish(); bus.emit("chat-prefill", p); } }, icon("comment"), h("span", null, p)))),
    h("div", { class: "ob-shortcuts" },
      ...([["Ctrl+L", "AI chat"], ["Ctrl+K", "Edit selected code with AI"], ["Ctrl+P", "Find a file"], ["Ctrl+`", "Terminal"], ["Ctrl+Shift+P", "Every command"]] as const)
        .map(([k, l]) => h("div", { class: "ob-shortcut" }, kbd(k), h("span", null, l)))),
    h("p", { class: "ob-note" }, icon("rocket"), " Reopen this guide any time from Help → Get Started. ", link("See what's new", () => void showPatchNotes())));
}

const STEPS: Step[] = [
  { id: "welcome", label: "Welcome", render: welcome, nextLabel: "Let's go" },
  { id: "how", label: "How it works", render: howItWorks },
  { id: "key", label: "AI key", render: connect, optional: true, ready: () => keyOk },
  { id: "model", label: "Model", render: models },
  { id: "safety", label: "Safety", render: safety },
  { id: "look", label: "Look", render: look },
  { id: "extras", label: "Extras", render: extras, optional: true },
  { id: "start", label: "Start", render: start, nextLabel: "Finish" },
];

// ---------------- Wizard shell ----------------

function go(i: number) {
  index = Math.max(0, Math.min(STEPS.length - 1, i));
  store.set("onboarding:step", index);
  render();
}

function render() {
  if (!host) return;
  const step = STEPS[index];
  const progress = h("div", { class: "ob-progress" }, h("div", { class: "ob-progress-fill", style: `width:${(index / (STEPS.length - 1)) * 100}%` }));
  const crumbs = h("div", { class: "ob-steps" }, ...STEPS.map((s, i) =>
    h("button", { class: `ob-step ${i === index ? "current" : i < index ? "done" : ""}`, disabled: i > index, onclick: () => go(i) },
      h("span", { class: "ob-step-dot" }, i < index ? icon("check") : String(i + 1)), h("span", { class: "ob-step-label" }, s.label))));

  const ready = step.ready ? step.ready() : true;
  const next = h("button", { class: "btn primary ob-next", disabled: !ready, onclick: () => (index === STEPS.length - 1 ? finish() : go(index + 1)) },
    step.nextLabel ?? "Next", index < STEPS.length - 1 ? icon("arrow-right") : null);
  const nav = h("div", { class: "ob-nav" },
    index > 0 ? h("button", { class: "btn ob-back", onclick: () => go(index - 1) }, icon("arrow-left"), " Back") : h("button", { class: "btn ob-back", onclick: () => finish() }, "Skip setup"),
    h("span", { class: "spacer" }),
    step.optional && !ready ? h("button", { class: "btn", onclick: () => go(index + 1) }, "Skip for now") : null,
    next);

  clear(host);
  host.append(h("div", { class: "ob" },
    h("div", { class: "ob-top" }, h("div", { class: "ob-brand" }, koduMark(), h("span", null, "Kodu setup")), crumbs),
    progress,
    h("div", { class: "ob-card", "data-step": step.id }, step.render()),
    nav));
}

function finish() {
  store.set("onboarded", true);
  store.set("onboarding:step", 0);
  closeCustomTab(TAB_ID);
}

/** Opens the setup wizard (also "Help: Get Started" in the palette). Resumes where it was left. */
export async function showGetStarted() {
  keyOk = state.settings["ai.gatewayEnabled"] && await hasKey();
  if (keyOk) void getCredits().then((c) => { balance = c?.balance ?? null; if (STEPS[index].id === "key") render(); });
  if (!host) {
    host = h("div", { class: "gs-tab" });
    // Enter moves to the next page, except while typing in a field or focused on a button.
    host.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement;
      if (e.key === "Enter" && !(t instanceof HTMLInputElement) && !(t instanceof HTMLButtonElement)) host?.querySelector<HTMLButtonElement>(".ob-next:not(:disabled)")?.click();
    });
    index = Math.min(store.get("onboarding:step", 0), STEPS.length - 1);
    render();
  }
  await openCustomTab({ id: TAB_ID, title: "Get Started", icon: "rocket", el: host, onClose: () => { host = null; store.set("onboarded", true); } });
}

/** First launch: open Get Started for new users. Existing installs that already have a key skip it. */
export async function initOnboarding() {
  if (store.get("onboarded", false)) return;
  if (await hasKey()) { store.set("onboarded", true); return; }
  await showGetStarted();
}
