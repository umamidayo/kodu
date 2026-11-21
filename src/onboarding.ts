// "Get Started": a first-run setup page for new installs. Kodu brings no keys of its own, so
// each user adds their own AI Gateway key here (stored in %APPDATA%\Kodu\gateway.key, never in a repo).
import { openUrl } from "@tauri-apps/plugin-opener";
import { state, store, bus, updateSetting } from "./state";
import { h, icon, clear } from "./ui";
import { openCustomTab, closeCustomTab } from "./editor";
import { hasKey, setKey, getCredits, loadModels, formatCost } from "./ai";
import { THEMES } from "./themes";
import { showSettings } from "./settingsView";
import { selectModel } from "./agent";
import { showPatchNotes } from "./updates";

const TAB_ID = "kodu-get-started";
const GATEWAY_URL = "https://vercel.com/ai-gateway";
const DISCORD_DEV_URL = "https://discord.com/developers/applications";

let host: HTMLElement | null = null;

function step(n: number, title: string, body: (HTMLElement | string | null)[], done = false, optional = false) {
  return h("section", { class: `gs-step ${done ? "done" : ""}` },
    h("div", { class: "gs-num" }, done ? icon("check") : String(n)),
    h("div", { class: "gs-body" },
      h("div", { class: "gs-title" }, title, optional ? h("span", { class: "gs-tag" }, "optional") : null),
      ...body));
}

async function render() {
  if (!host) return;
  const keyOk = await hasKey();
  clear(host);

  // 1. AI key
  const keyInput = h("input", { class: "field gs-key", type: "password", placeholder: keyOk ? "Key saved. Paste a new one to replace it" : "vck_…", autocomplete: "off", spellcheck: false });
  const keyMsg = h("div", { class: "muted small" });
  const saveKey = async () => {
    const k = keyInput.value.trim();
    if (!k) return;
    keyMsg.textContent = "Checking key…";
    await setKey(k);
    keyInput.value = "";
    const credits = await getCredits();
    if (credits) {
      await loadModels();
      bus.emit("ai-key-changed");
      keyMsg.textContent = `Connected. Credit balance: ${formatCost(credits.balance)}.`;
      setTimeout(() => void render(), 1200);
    } else {
      keyMsg.textContent = "Saved, but the Gateway didn't accept it. Double-check the key, or try again when you're online.";
    }
  };
  keyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") void saveKey(); });

  const themeSel = h("select", { class: "select" }, ...THEMES.map((t) => h("option", { value: t.id, selected: state.settings.theme === t.id }, t.name)));
  themeSel.addEventListener("change", () => void updateSetting("theme", themeSel.value));

  host.append(h("div", { class: "gs" },
    h("div", { class: "gs-hero" },
      h("h1", null, "Welcome to Kodu"),
      h("p", { class: "muted" }, "A few steps to set things up. Kodu never ships with API keys. Everything below stays on this PC, so nothing you enter here ends up in a repository.")),

    step(1, "Connect AI", [
      h("p", null, "Kodu's AI features (chat agent, autocomplete, Ctrl+K edits) run through the ",
        h("a", { class: "link", onclick: () => void openUrl(GATEWAY_URL) }, "Vercel AI Gateway"),
        ". You pay per token for what you use, with no subscription. Create a Gateway API key there, then paste it here."),
      h("div", { class: "gs-row" }, keyInput, h("button", { class: "btn primary", onclick: () => void saveKey() }, keyOk ? "Replace key" : "Save key")),
      keyMsg,
      h("p", { class: "muted small" }, "Stored in %APPDATA%\\Kodu\\gateway.key. You can also set the AI_GATEWAY_API_KEY environment variable instead."),
    ], keyOk),

    step(2, "Pick your models", [
      h("p", null, "Each mode (Agent, Plan, Ask, autocomplete, inline edit) remembers its own model. The defaults are inexpensive; the model browser compares price, speed and context size."),
      h("div", { class: "gs-row" },
        h("button", { class: "btn", onclick: () => void selectModel() }, icon("sparkle"), " Browse models"),
        h("button", { class: "btn", onclick: () => void showSettings("ai") }, icon("settings-gear"), " AI settings")),
    ], false, true),

    step(3, "Make it yours", [
      h("div", { class: "gs-row" }, h("span", null, "Theme"), themeSel,
        h("button", { class: "btn", onclick: () => void showSettings("appearance") }, "More appearance options")),
    ], false, true),

    step(4, "Show off on Discord", [
      h("p", null, "Rich presence shows the file and language you're working in on your Discord profile. Create an application on the ",
        h("a", { class: "link", onclick: () => void openUrl(DISCORD_DEV_URL) }, "Discord Developer Portal"),
        ", upload the icons from assets/discord in the Kodu repo under Rich Presence → Art Assets, and paste its Application ID in settings."),
      h("button", { class: "btn", onclick: () => void showSettings("discord") }, icon("comment-discussion"), " Discord settings"),
    ], state.settings["discord.presence"], true),

    step(5, "Open a project", [
      h("p", null, "Kodu checks for updates automatically and asks before installing them. ",
        h("a", { class: "link", onclick: () => void showPatchNotes() }, "See what's new"), "."),
      h("div", { class: "gs-row" },
        h("button", { class: "btn primary", onclick: () => { finish(); bus.emit("open-folder"); } }, icon("folder-opened"), " Open Folder"),
        h("button", { class: "btn", onclick: () => finish() }, "I'm done")),
    ], !!state.root),
  ));
}

function finish() {
  store.set("onboarded", true);
  closeCustomTab(TAB_ID);
}

/** Opens the Get Started page (also "Help: Get Started" in the palette). */
export async function showGetStarted() {
  if (!host) {
    host = h("div", { class: "gs-tab" });
    void render();
  }
  await openCustomTab({ id: TAB_ID, title: "Get Started", icon: "rocket", el: host, onClose: () => { host = null; store.set("onboarded", true); } });
}

/** First launch: open Get Started for new users. Existing installs that already have a key skip it. */
export async function initOnboarding() {
  if (store.get("onboarded", false)) return;
  if (await hasKey()) { store.set("onboarded", true); return; }
  await showGetStarted();
}
