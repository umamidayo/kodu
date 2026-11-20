// Project-level agent configuration: MCP servers, hooks, slash commands and skills.
// Reads .kodu/ first and falls back to the equivalent .claude/ files, so existing Claude Code setups work.
import { fs, resolveInRoot, join } from "./api";

export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface HookRule {
  matcher?: string;
  command: string;
}

export interface HookConfig {
  PreToolUse?: HookRule[];
  PostToolUse?: HookRule[];
}

export interface Skill {
  name: string;
  description: string;
  body: string;
}

export interface SlashCommand {
  name: string;
  description: string;
  template: string;
  /** Shown after the name in the / menu, e.g. "<issue-number>" (Claude Code's `argument-hint`). */
  argumentHint?: string;
}

async function readJson(root: string, rels: string[]): Promise<any | null> {
  for (const rel of rels) {
    const p = resolveInRoot(root, rel);
    if (!p || !(await fs.exists(p))) continue;
    try {
      return JSON.parse(await fs.readFile(p));
    } catch {
      return null;
    }
  }
  return null;
}

/** Splits a markdown file with optional `---` frontmatter into its fields and body. */
function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return { meta, body: m[2] };
}

async function listDirSafe(path: string) {
  return (await fs.readDir(path).catch(() => [])) as { name: string; path: string; is_dir: boolean }[];
}

export async function loadMcpServers(root: string): Promise<Record<string, McpServerConfig>> {
  const cfg = await readJson(root, [".kodu/mcp.json", ".mcp.json"]);
  return cfg?.mcpServers ?? {};
}

/** Accepts Claude's nested form ({ matcher, hooks: [{ command }] }) and the flat form ({ matcher, command }). */
function flattenRules(list: any[] | undefined): HookRule[] {
  const out: HookRule[] = [];
  for (const rule of list ?? []) {
    const inner: any[] = Array.isArray(rule?.hooks) ? rule.hooks : [rule];
    for (const h of inner) {
      if (typeof h?.command === "string") out.push({ matcher: rule.matcher, command: h.command });
    }
  }
  return out;
}

export async function loadHooks(root: string): Promise<HookConfig> {
  const cfg = await readJson(root, [".kodu/settings.json", ".claude/settings.json"]);
  const hooks = cfg?.hooks ?? {};
  return { PreToolUse: flattenRules(hooks.PreToolUse), PostToolUse: flattenRules(hooks.PostToolUse) };
}

export async function loadSkills(root: string): Promise<Skill[]> {
  const out: Skill[] = [];
  for (const dir of [".kodu/skills", ".claude/skills"]) {
    const base = resolveInRoot(root, dir);
    if (!base) continue;
    for (const entry of await listDirSafe(base)) {
      if (!entry.is_dir) continue;
      const file = join(entry.path, "SKILL.md");
      if (!(await fs.exists(file))) continue;
      const { meta, body } = parseFrontmatter(await fs.readFile(file));
      const name = meta.name || entry.name;
      if (out.some((s) => s.name === name)) continue;
      out.push({ name, description: meta.description ?? "", body });
    }
  }
  return out;
}

export async function loadSlashCommands(root: string): Promise<SlashCommand[]> {
  const out: SlashCommand[] = [];
  for (const dir of [".kodu/commands", ".claude/commands"]) {
    const base = resolveInRoot(root, dir);
    if (!base) continue;
    for (const entry of await listDirSafe(base)) {
      if (entry.is_dir || !entry.name.endsWith(".md")) continue;
      const name = entry.name.replace(/\.md$/, "");
      if (out.some((c) => c.name === name)) continue;
      const { meta, body } = parseFrontmatter(await fs.readFile(entry.path));
      out.push({ name, description: meta.description ?? "", template: body.trim(), argumentHint: meta["argument-hint"] || undefined });
    }
  }
  return out;
}

/** Expands `$ARGUMENTS` in a command template with the text typed after the command name. */
export function expandCommand(template: string, args: string): string {
  return template.replace(/\$ARGUMENTS/g, args);
}

/** Claude Code's names for Kodu's tools, so `.claude/settings.json` matchers like "Bash" or "Edit|Write" apply. */
const CLAUDE_TOOL_NAMES: Record<string, string> = {
  run_command: "Bash",
  shell_exec: "Bash",
  job_start: "Bash",
  edit_file: "Edit",
  write_file: "Write",
  read_file: "Read",
  list_dir: "LS",
  find_files: "Glob",
  search_files: "Grep",
  web_fetch: "WebFetch",
  web_search: "WebSearch",
  todo_write: "TodoWrite",
};

/**
 * Runs the matching hook commands. Returns each hook's output.
 * Exit code 2 blocks the tool call (Claude Code's convention, so shared configs behave the
 * same); any other non-zero exit is reported but doesn't block.
 */
export async function runHooks(
  rules: HookRule[] | undefined,
  toolName: string,
  payload: unknown,
  run: (command: string, stdin: string) => Promise<{ code: number | null; out: string }>,
): Promise<{ blocked: boolean; messages: string[] }> {
  const messages: string[] = [];
  let blocked = false;
  for (const rule of rules ?? []) {
    if (rule.matcher && !matches(rule.matcher, toolName)) continue;
    const res = await run(rule.command, JSON.stringify(payload)).catch((e) => ({ code: 1, out: String(e) }));
    const out = res.out.trim();
    if (res.code === 2) blocked = true;
    if (res.code !== 0 && res.code !== 2) messages.push(`(hook \`${rule.command}\` failed with exit code ${res.code ?? "?"})${out ? "\n" + out : ""}`);
    else if (out) messages.push(out);
  }
  return { blocked, messages };
}

/** Matchers are regexes over the tool name (Kodu's or Claude Code's alias); "*" or "" matches all. */
function matches(matcher: string, name: string) {
  if (matcher === "*" || matcher === "") return true;
  const names = [name, CLAUDE_TOOL_NAMES[name]].filter(Boolean) as string[];
  try {
    const re = new RegExp(`^(?:${matcher})$`);
    return names.some((n) => re.test(n));
  } catch {
    return matcher.split("|").some((m) => names.includes(m.trim()));
  }
}
