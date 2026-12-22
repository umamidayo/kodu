import type { ToolCall } from "./ai";

export type Phase = "prepare" | "request" | "tool" | "answer" | "approval";

export interface Progress {
  phase: Phase;
  label: string;
  started: number;
  changed: number;
  lastEvent: number;
  limit?: number;
}

export function startProgress(now = Date.now()): Progress {
  return { phase: "prepare", label: "Preparing project context", started: now, changed: now, lastEvent: now };
}

export function advance(p: Progress, phase: Phase, label: string, limit?: number, now = Date.now()) {
  p.changed = now;
  p.lastEvent = now;
  p.phase = phase;
  p.label = label;
  p.limit = limit;
}

export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export function describeProgress(p: Progress, queued: number, now = Date.now()) {
  const age = Math.max(0, now - p.lastEvent);
  let detail = "";
  if (p.phase === "request" && age >= 20_000) {
    detail = "No new output for " + clock(age) + (p.limit ? " · idle timeout " + clock(p.limit) : "");
  } else if (p.phase === "tool" && p.limit) {
    detail = clock(now - p.changed) + " / " + clock(p.limit) + " command limit";
  } else if (p.phase === "tool" && age >= 20_000) {
    detail = "Waiting for the tool · " + clock(age);
  }
  return { label: p.label + (queued ? " · " + queued + " queued" : ""), detail, elapsed: clock(now - p.started) };
}

export function shellSeconds(value: unknown) {
  return Math.min(Math.max(Math.floor(Number(value) || 120), 1), 900);
}

export function actionLabel(call: ToolCall) {
  const name = call.function.name;
  let a;
  try { a = JSON.parse(call.function.arguments || "{}") || {}; } catch { a = {}; }
  const target = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 90) : "";
  // Never put raw scripts, pasted code, URLs or command arguments in the status strip.
  switch (name) {
    case "shell_exec": case "run_command": case "Bash": case "PowerShell": {
      const purpose = target(a.description || a.purpose);
      const executable = String(a.command || "").match(/^\s*(?:&\s+)?([a-z][\w.-]{0,25})(?:\s|$)/i)?.[1];
      return purpose || (executable ? "Running " + executable : "Running a shell command");
    }
    case "read_file": return "Reading " + (target(a.path) || "a file");
    case "view_image": return "Opening " + (target(a.path) || "an image");
    case "write_file": case "edit_file": return "Editing " + (target(a.path) || "a file");
    case "delete_file": return "Deleting " + (target(a.path) || "a file");
    case "get_problems": return "Checking diagnostics";
    case "list_dir": return "Listing " + (target(a.path) || "project files");
    case "find_files": return "Finding files";
    case "search_files": case "codebase_search": return "Searching " + (target(a.path) || "the project");
    case "job_start": return "Starting a background job";
    case "job_read": case "job_list": return "Checking background jobs";
    case "job_stop": return "Stopping a background job";
    case "job_write": return "Sending input to a job";
    case "shell_reset": return "Resetting the shell";
    case "open_preview": case "preview_check": case "preview_console": return "Checking the web preview";
    case "app_check": return "Checking the selected window";
    case "web_search": return "Searching the web";
    case "web_fetch": return "Reading a web page";
    case "load_skill": return "Loading " + (target(a.name) || "a skill");
    case "spawn_agent": return "Waiting for subagents";
    case "propose_plan": return "Preparing a plan";
    case "todo_write": return "Updating tasks";
    case "switch_mode": return "Checking chat mode";
    default: return "Using " + (target(name).replaceAll("_", " ") || "a tool");
  }
}

export function commandTimeout(name: string, seconds: number, output: string) {
  const consequence = name === "shell_exec"
    ? "The persistent shell was stopped. The next shell command starts a fresh session."
    : "Kodu stopped waiting. The command may still be running in the background. Check before retrying.";
  return "The command hit the " + seconds + "s timeout. " + consequence + "\n" + (output || "(no output yet)");
}
