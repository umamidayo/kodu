// Discord Rich Presence: shows the open file and AI activity on the user's profile (opt-in setting).
import { invoke } from "@tauri-apps/api/core";
import { state, bus } from "./state";
import { basename } from "./api";
import { activeFile } from "./editor";
import { isRunning } from "./agent";
import icons from "./presenceIcons.json";

// Extension -> art asset key. The keys match the PNGs from scripts/discord-assets.mjs,
// which have to be uploaded under the Discord application (Rich Presence -> Art Assets).
const iconByExt = new Map<string, keyof typeof icons>();
for (const [key, icon] of Object.entries(icons) as [keyof typeof icons, (typeof icons)[keyof typeof icons]][])
  for (const ext of icon.ext) iconByExt.set(ext, key);

interface Images { largeImage: string; largeText: string; smallImage: string; smallText: string }

/** Keep the ghost prominent. Show a language badge only when the filename is shared. */
function images(file: string): Images {
  if (!file) return { largeImage: "kodu", largeText: "Kodu", smallImage: "", smallText: "" };
  const ext = file.includes(".") ? file.split(".").pop()!.toLowerCase() : "";
  const key = iconByExt.get(ext) ?? "file";
  return { largeImage: "kodu", largeText: "Kodu", smallImage: key, smallText: `Editing ${icons[key].name}` };
}

let lastSent = "";
let timer: ReturnType<typeof setTimeout> | null = null;

/** Builds the presence text from only the details the user allowed in settings. */
function text(): { details: string; state: string; images: Images } {
  const s = state.settings;
  const project = s["discord.showRepository"] && state.root ? basename(state.root) : "";
  const af = activeFile();
  const file = s["discord.showFile"] && af ? basename(af.path) : "";
  const line = s["discord.showLine"] && af?.selection ? af.selection.positionLineNumber : 0;
  const ai = s["discord.showAiStatus"] && isRunning();

  const details = file
    ? `Editing ${file}${line ? ` · line ${line}` : ""}`
    : project ? "Working on a project" : "In Kodu";
  const parts = [project && `Project: ${project}`, ai && "AI is working"].filter(Boolean);
  return { details, state: parts.join(" · ") || "Kodu", images: images(file) };
}

/** Pushes the current text to Discord, skipping the call when nothing changed. */
function push() {
  const clientId = state.settings["discord.clientId"].trim();
  if (!state.settings["discord.presence"] || !clientId || !state.root) return;
  const next = text();
  const key = `${clientId}|${next.details}|${next.state}|${next.images.largeImage}|${next.images.smallImage}`;
  if (key === lastSent) return;
  lastSent = key;
  invoke("presence_set", { clientId, ...next }).catch(() => {
    // Discord isn't running (or the IPC dropped). Retry on the next update, not in a loop.
    lastSent = "";
  });
}

/** Coalesces bursts of events (cursor moves, file switches) into one update. */
function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    push();
  }, 1500);
}

function clear() {
  lastSent = "";
  void invoke("presence_clear");
}

export function initPresence() {
  bus.on("settings", () => {
    if (state.settings["discord.presence"]) schedule();
    else clear();
  });
  bus.on("active-editor", schedule);
  bus.on("chat-mode", schedule);
  bus.on("ai-cost", schedule);
  bus.on("cursor", () => { if (state.settings["discord.showLine"]) schedule(); });
  window.addEventListener("beforeunload", () => { if (state.settings["discord.presence"]) clear(); });
  if (state.settings["discord.presence"]) schedule();
}
