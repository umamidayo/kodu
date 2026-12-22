// Global app state, settings and a minimal event bus.
import { fs, join } from "./api";
import { invoke } from "@tauri-apps/api/core";

export interface Settings {
  /** Theme id, e.g. "kodu-dark", "one-dark", "dracula" (see themes.ts). */
  theme: string;
  /** Window opacity, 0.3 (very see-through) to 1 (solid). */
  "window.opacity": number;
  /** Backdrop behind see-through areas: "none", "blur", "acrylic" or "mica" (Windows 11). */
  "window.effect": "none" | "blur" | "acrylic" | "mica";
  fontSize: number;
  fontFamily: string;
  wordWrap: "off" | "on";
  minimap: boolean;
  autoSave: boolean;
  formatOnSave: boolean;
  /** Remove spaces/tabs at line ends on save (never in Markdown, where they mean a line break). */
  "files.trimTrailingWhitespace": boolean;
  /** Make sure saved files end with a newline. */
  "files.insertFinalNewline": boolean;
  /** Select (and expand down to) the active file in the explorer. */
  "explorer.autoReveal": boolean;
  /** Terminal profile id: "powershell", "pwsh", "cmd", "gitbash" or "wsl". */
  "terminal.defaultProfile": string;
  "terminal.fontSize": number;
  "ai.gatewayEnabled": boolean;
  "ai.planOnly": boolean;
  "ai.commitModel": string;
  "ai.mergeModel": string;
  "ai.summaryModel": string;
  "ai.titleModel": string;
  /** Provider-qualified model for the chat agent. */
  "ai.chatModel": string;
  /** Model for Plan mode ("" = same as the Agent model). */
  "ai.planModel": string;
  /** Model for Ask mode ("" = same as the Agent model). */
  "ai.askModel": string;
  /** Favorite models, shown in the chat model dropdown. */
  "ai.models": string[];
  "ai.autocomplete": boolean;
  "ai.autocompleteModel": string;
  /** Model for inline edit (Ctrl+K). */
  "ai.editModel": string;
  /** Let the agent run terminal commands without asking. */
  "ai.autoApproveCommands": boolean;
  "ai.windowsNotifications": boolean;
  "ai.chatSuggestions": boolean;
  "ai.taskbarBadge": boolean;
  "ai.notifyOnDecision": boolean;
  "ai.notifyOnFinish": boolean;
  "ai.cliIdleMinutes": number;
  "ai.maxSteps": number;
  /** Hard ceiling the step budget may auto-extend to while the agent is productive. */
  "ai.maxStepsCeiling": number;
  /** Summarize old turns automatically when the chat nears the model's context limit. */
  "ai.autoSummarize": boolean;
  /** Fraction of the model's context window usable for prompt + history (0..1). */
  "ai.contextReserve": number;
  /** Hard cap on prompt size (tokens) before compaction kicks in, whatever the model's window.
   *  1M-token models would otherwise resend hundreds of thousands of tokens every step. */
  "ai.contextMaxTokens": number;
  /** Ask the AI Gateway to apply provider prompt caching (Anthropic needs it; ~90% off cached input). */
  "ai.promptCaching": boolean;
  /** Model for sub-agent runs ("" = the current chat model). */
  "ai.subagentModel": string;
  /** Step cap for each sub-agent run. */
  "ai.subagentMaxSteps": number;
  /** Semantic codebase index (opt-in: embedding the workspace costs tokens). */
  "ai.indexEnabled": boolean;
  "ai.indexModel": string;
  /** Show the current file and AI activity on your Discord profile (opt-in). */
  "discord.presence": boolean;
  /** Discord application id (from discord.com/developers) that the presence is registered under. */
  "discord.clientId": string;
  /** Privacy: which details appear in the Discord presence. */
  "discord.showRepository": boolean;
  "discord.showFile": boolean;
  "discord.showLine": boolean;
  "discord.showAiStatus": boolean;
  /** Check GitHub for a new Kodu release on startup and every few hours. */
  "updates.autoCheck": boolean;
  /** Path to claude.exe; empty = find it on PATH. */
  "claudeCode.path": string;
  "codex.path": string;
  "gemini.path": string;
  /** Serve Kodu's codebase index to Claude Code over MCP (codebase_search). */
  "claudeCode.codebaseSearch": boolean;
  /** Route Claude Code through a local Headroom compression proxy. */
  "claudeCode.headroom": boolean;
  "claudeCode.headroomPort": number;
  /** Ponytail plugin (installed into the user's Claude Code) and its default level. */
  "claudeCode.ponytail": boolean;
  "claudeCode.ponytailMode": string;
}

export const defaultSettings: Settings = {
  theme: "kodu-dark",
  "window.opacity": 1,
  "window.effect": "none",
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace",
  wordWrap: "off",
  minimap: true,
  autoSave: false,
  formatOnSave: false,
  "files.trimTrailingWhitespace": true,
  "files.insertFinalNewline": true,
  "explorer.autoReveal": true,
  "terminal.defaultProfile": "powershell",
  "terminal.fontSize": 13,
  "ai.gatewayEnabled": false,
  "ai.planOnly": false,
  "ai.chatModel": "codex-cli/default",
  "ai.commitModel": "codex-cli/default",
  "ai.mergeModel": "codex-cli/default",
  "ai.summaryModel": "codex-cli/default",
  "ai.titleModel": "local/title",
  "ai.planModel": "",
  "ai.askModel": "",
  "ai.models": [
    "openai/gpt-5-mini",
    "moonshotai/kimi-k2",
    "zai/glm-4.6",
    "anthropic/claude-sonnet-5.5",
    "anthropic/claude-opus-5.5",
    "anthropic/claude-haiku-5.5",
    "openai/gpt-5.5",
    "openai/gpt-5.3-codex",
    "google/gemini-3.5-flash",
  ],
  "ai.autocomplete": false,
  "ai.autocompleteModel": "ollama/qwen2.5-coder:1.5b",
  "ai.editModel": "codex-cli/default",
  "ai.autoApproveCommands": false,
  "ai.windowsNotifications": true,
  "ai.chatSuggestions": true,
  "ai.taskbarBadge": true,
  "ai.notifyOnDecision": true,
  "ai.notifyOnFinish": true,
  "ai.cliIdleMinutes": 8,
  "ai.maxSteps": 40,
  "ai.maxStepsCeiling": 200,
  "ai.autoSummarize": true,
  "ai.contextReserve": 0.6,
  "ai.contextMaxTokens": 80_000,
  "ai.promptCaching": true,
  "ai.subagentModel": "",
  "ai.subagentMaxSteps": 25,
  /** Semantic codebase index (opt-in: embedding the workspace costs tokens). */
  "ai.indexEnabled": false,
  "ai.indexModel": "ollama/embeddinggemma",
  "discord.presence": false,
  "discord.clientId": "",
  "discord.showRepository": true,
  "discord.showFile": true,
  "discord.showLine": false,
  "discord.showAiStatus": true,
  "updates.autoCheck": true,
  "claudeCode.path": "",
  "codex.path": "",
  "gemini.path": "",
  "claudeCode.codebaseSearch": true,
  "claudeCode.headroom": false,
  "claudeCode.headroomPort": 8787,
  "claudeCode.ponytail": false,
  "claudeCode.ponytailMode": "full",
};

export const state = {
  root: null as string | null,
  settings: { ...defaultSettings },
  settingsPath: "",
  /** Path copied with Ctrl+C in the explorer (pasting it into the chat attaches the file). */
  copiedPath: null as string | null,
};

type Handler = (payload?: unknown) => void;
const handlers = new Map<string, Set<Handler>>();

export const bus = {
  on(event: string, fn: Handler) {
    if (!handlers.has(event)) handlers.set(event, new Set());
    handlers.get(event)!.add(fn);
    return () => handlers.get(event)!.delete(fn);
  },
  emit(event: string, payload?: unknown) {
    handlers.get(event)?.forEach((fn) => fn(payload));
  },
};

export async function loadSettings() {
  const dir = await fs.configDir();
  state.settingsPath = join(dir, "settings.json");
  try {
    const raw = await fs.readFile(state.settingsPath);
    // Allow // comments in the settings file.
    const parsed = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
    state.settings = { ...defaultSettings, ...parsed };
    if (state.settings["ai.planOnly"]) state.settings["ai.gatewayEnabled"] = false;
    // Upgrade once. Keep existing paid routes for configured Gateway users.
    // Never silently redirect an existing user's code to another account.
    if (parsed["ai.gatewayEnabled"] === undefined) {
      state.settings["ai.gatewayEnabled"] = !state.settings["ai.planOnly"] && await invoke<boolean>("ai_key_status").catch(() => false);
      state.settings["ai.commitModel"] = parsed["ai.commitModel"] || state.settings["ai.editModel"];
      state.settings["ai.mergeModel"] = parsed["ai.mergeModel"] || state.settings["ai.editModel"];
      state.settings["ai.summaryModel"] = parsed["ai.summaryModel"] || state.settings["ai.editModel"];
      await fs.writeFile(state.settingsPath, JSON.stringify(state.settings, null, 2)).catch(console.error);
    }
  } catch {
    state.settings = { ...defaultSettings };
    await fs.writeFile(state.settingsPath, JSON.stringify(defaultSettings, null, 2)).catch(() => {});
  }
  bus.emit("settings");
}

export async function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  await updateSettings({ [key]: value });
}

let pendingSave = Promise.resolve();
export async function updateSettings(patch: Partial<Settings>) {
  Object.assign(state.settings, patch);
  const data = JSON.stringify(state.settings, null, 2);
  pendingSave = pendingSave.catch(() => {}).then(() => fs.writeFile(state.settingsPath, data));
  await pendingSave;
  bus.emit("settings");
}

// Small per-user preferences. Transcripts are stored separately by chatHistory.
export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(`kodu:${key}`);
      return v === null ? fallback : (JSON.parse(v) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(`kodu:${key}`, JSON.stringify(value));
    } catch {
      /* quota exceeded; non-critical */
    }
  },
};
