import { invoke } from "@tauri-apps/api/core";

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface SearchMatch {
  path: string; // relative, forward slashes
  line: number;
  col: number;
  len: number;
  text: string;
}

export interface ShellOutput {
  code: number | null;
  stdout: string;
  stderr: string;
  timed_out: boolean;
}

export const fs = {
  readDir: (path: string) => invoke<DirEntry[]>("read_dir", { path }),
  readFile: (path: string) => invoke<string>("read_file", { path }),
  readBase64: (path: string, root?: string) => invoke<string>("read_file_base64", { path, root }),
  stat: (path: string) => invoke<[number, boolean]>("stat_path", { path }).then(([size, isDir]) => ({ size, isDir })),
  writeFile: (path: string, content: string) => invoke<void>("write_file", { path, content }),
  createDir: (path: string) => invoke<void>("create_dir", { path }),
  rename: (from: string, to: string) => invoke<void>("rename_path", { from, to }),
  /** Copies a file or folder; adds " copy" / " copy 2" … on name clashes and returns the path used. */
  copy: (from: string, to: string) => invoke<string>("copy_path", { from, to }),
  remove: (path: string) => invoke<void>("delete_path", { path }),
  exists: (path: string) => invoke<boolean>("path_exists", { path }),
  listFiles: (root: string, limit?: number) => invoke<string[]>("list_files", { root, limit }),
  configDir: () => invoke<string>("config_dir"),
  showInExplorer: (path: string) => invoke<void>("show_in_explorer", { path }),
};

export const search = (root: string, query: string, regex: boolean, caseSensitive: boolean, maxResults?: number, path?: string) =>
  invoke<SearchMatch[]>("search", { root, query, regex, caseSensitive, maxResults, path });

export const git = (cwd: string, args: string[]) => invoke<string>("git", { cwd, args });

export const runShell = (cwd: string, commandLine: string, timeoutSecs?: number) =>
  invoke<ShellOutput>("run_shell", { cwd, commandLine, timeoutSecs });

export interface JobInfo {
  id: number;
  command_line: string;
  running: boolean;
  code: number | null;
  output: string;
}

export const shellExec = (cwd: string, commandLine: string, timeoutSecs?: number) =>
  invoke<ShellOutput>("shell_exec", { cwd, commandLine, timeoutSecs });
export const shellReset = () => invoke<void>("shell_reset");
export const jobStart = (cwd: string, commandLine: string) => invoke<number>("job_start", { cwd, commandLine });
export const jobRead = (id: number) => invoke<JobInfo>("job_read", { id });
export const jobList = () => invoke<JobInfo[]>("job_list");
export const jobStop = (id: number) => invoke<void>("job_stop", { id });
export const jobWrite = (id: number, input: string) => invoke<void>("job_write", { id, input });

export interface McpTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export const mcpConnect = (name: string, command: string, args: string[], env: Record<string, string>, cwd: string) =>
  invoke<McpTool[]>("mcp_connect", { name, command, args, env, cwd });
export const mcpCall = (name: string, tool: string, args: unknown) => invoke<string>("mcp_call", { name, tool, arguments: args });
export const mcpDisconnect = (name: string) => invoke<void>("mcp_disconnect", { name });

// ---- Paths (Windows-style absolute paths; workspace-relative paths use forward slashes) ----

export function normalize(p: string): string {
  return p.replace(/\//g, "\\").replace(/\\+$/, "");
}

export function join(...parts: string[]): string {
  return normalize(parts.filter(Boolean).join("\\").replace(/\\{2,}/g, "\\"));
}

export function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : p;
}

/** Folder part of a workspace-relative path ("" for files at the root). */
export function relDir(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i > 0 ? rel.slice(0, i) : "";
}

export function relative(root: string, abs: string): string {
  const r = normalize(root).toLowerCase();
  const a = normalize(abs);
  if (a.toLowerCase() === r) return ".";
  if (a.toLowerCase().startsWith(r + "\\")) return a.slice(r.length + 1).replace(/\\/g, "/");
  return a;
}

/** Resolves a workspace-relative path; returns null if it escapes the root. */
export function resolveInRoot(root: string, rel: string): string | null {
  if (/^[a-zA-Z]:[\\/]/.test(rel)) {
    const n = normalize(rel);
    return n.toLowerCase() === normalize(root).toLowerCase() || n.toLowerCase().startsWith(normalize(root).toLowerCase() + "\\") ? n : null;
  }
  const stack: string[] = [];
  for (const seg of rel.split(/[\\/]/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!stack.length) return null;
      stack.pop();
    } else stack.push(seg);
  }
  return join(normalize(root), ...stack);
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i;
export function isImagePath(p: string) {
  return IMAGE_EXT.test(p);
}

export function imageMime(p: string) {
  const ext = p.toLowerCase().split(".").pop() ?? "";
  return ({ jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml", ico: "image/x-icon" } as Record<string, string>)[ext] ?? `image/${ext}`;
}

export function samePath(a: string, b: string): boolean {
  return normalize(a).toLowerCase() === normalize(b).toLowerCase();
}
