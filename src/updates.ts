// Auto-updates from GitHub Releases (tauri-plugin-updater) and the patch notes page.
// The updater reads latest.json from the newest release; each build is signed in CI and
// verified here against the public key in tauri.conf.json before it installs.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { marked } from "marked";
import { state, store } from "./state";
import { h, icon, toast, confirmBox } from "./ui";
import { openCustomTab, hasUnsaved, saveAll } from "./editor";
import { isRunning, flushChatHistory } from "./agent";
import changelog from "../CHANGELOG.md?raw";

export const REPO_URL = "https://github.com/umamidayo/kodu";
const releaseUrl = (v: string) => `${REPO_URL}/releases/tag/v${v}`;

/** How often a running Kodu looks for updates. Shared across windows (each is its own process). */
const AUTO_INTERVAL = 6 * 60 * 60 * 1000;

let version = "";
let card: HTMLElement | null = null;
let checking = false;

export async function appVersion() {
  if (!version) version = await getVersion();
  return version;
}

export type CheckResult = { kind: "none" } | { kind: "available"; version: string } | { kind: "error"; message: string };

/** Looks for a newer release. Shows the update card when one exists; `manual` also reports "up to date". */
export async function checkForUpdates(manual = false): Promise<CheckResult> {
  if (checking) return { kind: "none" };
  checking = true;
  try {
    store.set("update:lastCheck", Date.now());
    const update = await check();
    if (!update) {
      if (manual) toast(`Kodu ${await appVersion()} is the latest version.`, "success", 2500);
      return { kind: "none" };
    }
    showUpdateCard(update);
    return { kind: "available", version: update.version };
  } catch (e) {
    const message = String(e);
    if (manual) toast(`Couldn't check for updates: ${message}`, "error");
    return { kind: "error", message };
  } finally {
    checking = false;
  }
}

/** The "update available" notification: update and restart now, or skip until next time. */
function showUpdateCard(update: Update) {
  card?.remove();
  const status = h("div", { class: "update-status muted small" });
  const bar = h("div", { class: "update-progress" }, h("div", { class: "update-progress-fill" }));
  const installBtn = h("button", { class: "btn small primary" }, "Update & restart");
  const skipBtn = h("button", { class: "btn small" }, "Skip for now");
  card = h("div", { class: "update-card", role: "alertdialog" },
    h("div", { class: "update-head" }, icon("cloud-download"),
      h("span", { class: "update-title" }, `Kodu ${update.version} is available`)),
    h("div", { class: "muted small" }, `You're on ${update.currentVersion}. `,
      h("a", { class: "link", onclick: () => void openUrl(releaseUrl(update.version)) }, "Release notes")),
    status, bar,
    h("div", { class: "update-actions" }, skipBtn, installBtn));
  skipBtn.onclick = () => { card?.remove(); card = null; };
  installBtn.onclick = () => void install(update, installBtn, skipBtn, status, bar);
  document.body.append(card);
}

async function install(update: Update, installBtn: HTMLButtonElement, skipBtn: HTMLButtonElement, status: HTMLElement, bar: HTMLElement) {
  if (isRunning() && !(await confirmBox("The AI agent is still working. Restarting stops it. Update anyway?", "Update & restart"))) return;
  if (hasUnsaved()) {
    if (!(await confirmBox("You have unsaved files. Save them and restart to update?", "Save & update"))) return;
    await saveAll();
  }
  installBtn.disabled = skipBtn.disabled = true;
  bar.classList.add("on");
  const fill = bar.firstElementChild as HTMLElement;
  let total = 0, got = 0;
  try {
    await update.download((e) => {
      if (e.event === "Started") { total = e.data.contentLength ?? 0; status.textContent = "Downloading…"; }
      else if (e.event === "Progress") {
        got += e.data.chunkLength;
        if (total) { fill.style.width = `${Math.min(100, (got / total) * 100)}%`; status.textContent = `Downloading… ${Math.round((got / total) * 100)}%`; }
      } else if (e.event === "Finished") { fill.style.width = "100%"; }
    });
    status.textContent = "Saving chat history…";
    await flushChatHistory();
    status.textContent = "Installing…";
    await update.install();
    store.set("update:justUpdatedFrom", update.currentVersion);
    await relaunch();
  } catch (e) {
    status.textContent = "";
    bar.classList.remove("on");
    installBtn.disabled = skipBtn.disabled = false;
    toast(`Update failed: ${e}`, "error");
  }
}

/** Startup: announce a finished update, then check now (if due) and every few hours. */
export function initUpdates() {
  void appVersion().then((v) => {
    const from = store.get<string | null>("update:justUpdatedFrom", null);
    if (from && from !== v) toast(`Kodu updated to ${v}.`, "success", 8000, { label: "What's new", run: () => void showPatchNotes() });
    store.set("update:justUpdatedFrom", null);
  });
  if (import.meta.env.DEV) return; // dev builds aren't installed, so there's nothing to update
  const tick = () => {
    if (!state.settings["updates.autoCheck"]) return;
    if (Date.now() - store.get<number>("update:lastCheck", 0) < AUTO_INTERVAL) return;
    void checkForUpdates(false);
  };
  setTimeout(tick, 5000);
  setInterval(tick, 30 * 60 * 1000);
}

// ---------------- Patch notes ----------------

let notesEl: HTMLElement | null = null;

/** Opens CHANGELOG.md (bundled at build time) as a tab. */
export async function showPatchNotes() {
  if (!notesEl) {
    const current = await appVersion();
    const doc = h("article", { class: "md-doc patch-notes" });
    // Our own trusted file, so plain marked output is fine here.
    doc.innerHTML = marked.parse(changelog.replace(/^# .*\n+(.*\n)*?(?=## )/, "")) as string;
    for (const h2 of doc.querySelectorAll("h2")) {
      const v = h2.textContent?.match(/\[([^\]]+)\]/)?.[1];
      if (v === current) h2.append(h("span", { class: "patch-current" }, "installed"));
    }
    notesEl = h("div", { class: "md-view" },
      h("div", { class: "md-bar" }, icon("history"), h("span", null, `Patch notes · you're on ${current}`), h("span", { class: "spacer" }),
        h("a", { class: "link small", onclick: () => void openUrl(`${REPO_URL}/releases`) }, "All releases on GitHub")),
      h("div", { class: "md-scroll" }, doc));
  }
  await openCustomTab({ id: "kodu-patch-notes", title: "Patch Notes", icon: "history", el: notesEl, onClose: () => { notesEl = null; } });
}
