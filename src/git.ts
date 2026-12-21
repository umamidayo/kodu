// Source control panel: status, staging, diffs, commit (with AI message), branches, sync and history.
import { git as runGit, join, basename, relDir } from "./api";
import { state, bus } from "./state";
import { h, icon, iconButton, clear, toast, confirmBox, inputBox, contextMenu, debounce, MenuItem } from "./ui";
import { openDiff, openFile, closeDiff, saveAll } from "./editor";
import { pick } from "./palette";
import { complete } from "./ai";
import { fileIconEl } from "./icons";
import { fs } from "./api";

interface Change {
  path: string; // relative, forward slashes
  status: string; // M A D R C U ?
  origPath?: string;
}

export const gitState = {
  isRepo: false,
  branch: "",
  upstream: "",
  ahead: 0,
  behind: 0,
  staged: [] as Change[],
  unstaged: [] as Change[],
  conflicts: [] as Change[],
};

let host: HTMLElement;
let bodyEl: HTMLElement;
let commitBox: HTMLElement;
let msgInput: HTMLTextAreaElement;
let busy = "";
const collapsedSections = new Set<string>(["history"]);
const expandedCommits = new Map<string, Change[]>();
let history: { hash: string; subject: string; author: string; date: string }[] = [];

const g = (args: string[]) => runGit(state.root!, args);
const abs = (rel: string) => join(state.root!, ...rel.split("/"));

export function initGit(el: HTMLElement) {
  host = el;
  msgInput = h("textarea", { class: "field commit-input", placeholder: "Commit message", title: "Ctrl+Enter to commit", "aria-label": "Commit message", rows: 1, spellcheck: true });
  msgInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); void commit(); }
  });
  if (!CSS.supports("field-sizing", "content")) {
    const resizeMessage = () => {
      if (!msgInput.clientWidth) return;
      msgInput.style.height = "auto";
      msgInput.style.height = Math.min(200, msgInput.scrollHeight + 2) + "px";
    };
    msgInput.addEventListener("input", resizeMessage);
    let width = 0;
    new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      resizeMessage();
    }).observe(msgInput);
  }
  commitBox = h("div", { class: "commit-box" },
    h("div", { class: "commit-input-wrap" }, msgInput,
      iconButton("sparkle", "Generate commit message with AI", () => generateMessage(), "commit-ai")));
  bodyEl = h("div", { class: "scm-body" });
  host.append(
    h("div", { class: "view-header" }, h("span", { class: "view-title-text" }, "SOURCE CONTROL"), h("span", { class: "spacer" }),
      iconButton("refresh", "Refresh", () => refreshGit()),
      iconButton("repo-pull", "Pull", () => sync("pull")),
      iconButton("repo-push", "Push", () => sync("push")),
      iconButton("ellipsis", "More Actions", (e) => moreMenu(e))),
    bodyEl,
  );
  const deb = debounce(() => refreshGit(), 400);
  bus.on("fs-changed", deb);
  bus.on("saved", deb);
  window.addEventListener("focus", deb);
}

function parseStatus(out: string) {
  const parts = out.split("\0");
  gitState.staged = [];
  gitState.unstaged = [];
  gitState.conflicts = [];
  gitState.ahead = gitState.behind = 0;
  gitState.upstream = "";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith("## ")) {
      const m = p.slice(3).match(/^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/);
      let branch = m?.[1] ?? "";
      if (branch.startsWith("No commits yet on ")) branch = branch.slice(18);
      if (branch.startsWith("HEAD (no branch)")) branch = "(detached)";
      gitState.branch = branch;
      gitState.upstream = m?.[2] ?? "";
      const info = m?.[3] ?? "";
      gitState.ahead = Number(info.match(/ahead (\d+)/)?.[1] ?? 0);
      gitState.behind = Number(info.match(/behind (\d+)/)?.[1] ?? 0);
      continue;
    }
    const x = p[0], y = p[1];
    const path = p.slice(3);
    let origPath: string | undefined;
    if (x === "R" || x === "C") origPath = parts[++i];
    if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) { gitState.conflicts.push({ path, status: "U" }); continue; }
    if (x === "?" && y === "?") { gitState.unstaged.push({ path, status: "?" }); continue; }
    if (x !== " ") gitState.staged.push({ path, status: x, origPath });
    if (y !== " ") gitState.unstaged.push({ path, status: y });
  }
}

export async function refreshGit() {
  if (!state.root) { gitState.isRepo = false; render(); return; }
  try {
    // "-- ." scopes status to the workspace: opened inside a bigger repo (e.g. a home folder
    // under git), git would otherwise enumerate every untracked file in that whole repo.
    // Avoid index writes that trigger another status check through the watcher.
    const out = await g(["--no-optional-locks", "-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "-b", "--untracked-files=all", "--", "."]);
    gitState.isRepo = true;
    parseStatus(out);
  } catch {
    gitState.isRepo = false;
    gitState.branch = "";
    gitState.staged = gitState.unstaged = gitState.conflicts = [];
  }
  if (gitState.isRepo && !collapsedSections.has("history")) await loadHistory();
  const map = new Map<string, string>();
  for (const c of gitState.staged) map.set(c.path, c.status === "?" ? "U" : c.status);
  for (const c of gitState.unstaged) map.set(c.path, c.status === "?" ? "U" : c.status);
  for (const c of gitState.conflicts) map.set(c.path, "C");
  bus.emit("git-status", map);
  bus.emit("git-branch");
  render();
}

async function loadHistory() {
  try {
    const out = await g(["log", "-40", "--format=%H%x1f%s%x1f%an%x1f%cr"]);
    history = out.trim().split("\n").filter(Boolean).map((l) => {
      const [hash, subject, author, date] = l.split("\x1f");
      return { hash, subject, author, date };
    });
  } catch {
    history = [];
  }
}

function render() {
  if (!bodyEl) return;
  // Detaching the textarea during a status refresh drops focus and interrupts typing.
  if (state.root && gitState.isRepo) {
    if (commitBox.parentElement !== bodyEl) bodyEl.replaceChildren(commitBox);
    while (commitBox.nextSibling) commitBox.nextSibling.remove();
    while (commitBox.childElementCount > 1) commitBox.lastElementChild!.remove();
  } else {
    clear(bodyEl);
  }
  if (!state.root) { bodyEl.append(h("div", { class: "empty-view" }, "Open a folder to use source control.")); return; }
  if (!gitState.isRepo) {
    bodyEl.append(h("div", { class: "empty-view" }, h("p", null, "This folder is not a git repository."),
      h("button", { class: "btn primary", onclick: async () => { await g(["init"]).catch((e) => toast(String(e), "error")); refreshGit(); } }, "Initialize Repository")));
    return;
  }
  const total = gitState.staged.length + gitState.unstaged.length + gitState.conflicts.length;
  const commitLabel = gitState.staged.length ? "Commit" : gitState.unstaged.length ? "Commit All" : "Commit";
  const syncLabel = gitState.ahead || gitState.behind ? `Sync ${gitState.behind ? gitState.behind + "↓ " : ""}${gitState.ahead ? gitState.ahead + "↑" : ""}` : "";
  commitBox.append(
    h("div", { class: "commit-actions" },
      h("button", { class: "btn primary grow", disabled: !!busy || !total, onclick: () => commit() }, busy === "commit" ? icon("loading", "codicon-modifier-spin") : icon("check"), ` ${commitLabel}`),
      h("button", { class: "btn primary", title: "Commit & Push", disabled: !!busy || !total, onclick: () => commit(true) }, icon("cloud-upload"))),
  );
  if (syncLabel || !gitState.upstream) {
    commitBox.append(h("button", { class: "btn grow", disabled: !!busy, onclick: () => sync(syncLabel ? "sync" : "push") },
      busy === "sync" || busy === "push" || busy === "pull" ? icon("loading", "codicon-modifier-spin") : icon(gitState.upstream ? "sync" : "cloud-upload"), " ", syncLabel || "Publish Branch"));
  }
  if (gitState.conflicts.length) {
    const s = section("conflicts", "Merge Changes", gitState.conflicts, "unstaged");
    // "Stage all resolved" is only meaningful once every conflict file has no markers left.
    s.append(h("div", { class: "scm-section-footer" },
      h("button", { class: "btn small", disabled: !!busy, onclick: async () => {
        const withMarkers: string[] = [];
        for (const c of gitState.conflicts) {
          try { if ((await fs.readFile(abs(c.path))).match(/^(<{7}|={7}|>{7})/m)) withMarkers.push(c.path); } catch { /* gone */ }
        }
        if (withMarkers.length) return toast(`Still ${withMarkers.length} file(s) with conflict markers: ${withMarkers.join(", ")}`, "error", 6000);
        await op(gitState.conflicts.map((c) => ["add", "--", c.path]).flat());
      } }, icon("check"), " Stage all resolved")));
    bodyEl.append(s);
  }  if (gitState.staged.length) bodyEl.append(section("staged", "Staged Changes", gitState.staged, "staged"));
  bodyEl.append(section("changes", "Changes", gitState.unstaged, "unstaged"));
  bodyEl.append(historySection());
}

/** Most change rows rendered per section. */
const MAX_ROWS = 500;

function section(id: string, title: string, items: Change[], kind: "staged" | "unstaged") {
  const collapsed = collapsedSections.has(id);
  const header = h("div", { class: "scm-section-header", onclick: () => { collapsed ? collapsedSections.delete(id) : collapsedSections.add(id); render(); } },
    icon(collapsed ? "chevron-right" : "chevron-down"), h("span", null, title), h("span", { class: "spacer" }),
    kind === "staged"
      ? iconButton("remove", "Unstage All", () => op(["reset", "-q"]))
      : h("span", { class: "row-actions" },
          iconButton("discard", "Discard All Changes", () => discardAll()),
          iconButton("add", "Stage All", () => op(["add", "-A"]))),
    h("span", { class: "count-badge" }, String(items.length)));
  const list = h("div", { class: "scm-list" });
  if (!collapsed) {
    // Rows are full DOM nodes with icons and handlers; a repo with hundreds of thousands of
    // untracked files froze the window for ~25s building them all. Show a bounded slice.
    for (const c of items.slice(0, MAX_ROWS)) list.append(changeRow(c, kind));
    if (items.length > MAX_ROWS) {
      list.append(h("div", { class: "empty-view small" },
        `…and ${(items.length - MAX_ROWS).toLocaleString()} more files (showing the first ${MAX_ROWS}). Consider a .gitignore.`));
    }
  }
  return h("div", { class: "scm-section" }, header, list);
}

function changeRow(c: Change, kind: "staged" | "unstaged") {
  const name = c.path.split("/").pop()!;
  const dir = relDir(c.path);
  const letter = c.status === "?" ? "U" : c.status;
  const conflict = c.status === "U";
  return h("div", { class: `row scm-row git-${letter}`, title: c.path, onclick: () => (conflict ? void openFile(abs(c.path)) : openChange(c, kind)),
    oncontextmenu: (e: MouseEvent) => {
      e.preventDefault();
      const items: (MenuItem | "-")[] = [
        { label: conflict ? "Open File" : "Open Changes", icon: conflict ? "go-to-file" : "diff", action: () => (conflict ? void openFile(abs(c.path)) : openChange(c, kind)) },
        { label: "Open File", icon: "go-to-file", action: () => openFile(abs(c.path)) },
        { label: "Add to AI Chat", icon: "sparkle", action: () => bus.emit("chat-add-file", abs(c.path)) },
        "-",
        ...(conflict ? ([
          { label: "Accept All Current (ours)", icon: "arrow-left", action: () => void op(["checkout", "--ours", "--", c.path]) },
          { label: "Accept All Incoming (theirs)", icon: "arrow-right", action: () => void op(["checkout", "--theirs", "--", c.path]) },
          { label: "Mark as Resolved", icon: "check", action: () => void op(["add", "--", c.path]) },
          "-",
        ] as (MenuItem | "-")[]) : []),
        kind === "staged" ? { label: "Unstage", icon: "remove", action: () => void unstage(c) } : { label: "Stage", icon: "add", action: () => void stage(c) },
        ...(kind === "unstaged" ? ([{ label: "Discard Changes", icon: "discard", danger: true, action: () => void discard(c) }] as (MenuItem | "-")[]) : []),
      ];
      contextMenu(e.clientX, e.clientY, items);
    } },
    h("span", { class: "twisty" }), fileIconEl(name),
    h("span", { class: "row-label" }, name, " ", h("span", { class: "muted" }, dir)),
    h("span", { class: "row-actions" },
      iconButton("go-to-file", "Open File", () => openFile(abs(c.path))),
      conflict ? iconButton("check", "Mark as Resolved", () => void op(["add", "--", c.path])) : kind === "unstaged" && c.status !== "U" ? iconButton("discard", "Discard Changes", () => discard(c)) : null,
      kind === "staged" ? iconButton("remove", "Unstage", () => unstage(c)) : iconButton("add", "Stage", () => stage(c))),
    h("span", { class: "git-badge" }, letter));
}

function historySection() {
  const collapsed = collapsedSections.has("history");
  const header = h("div", { class: "scm-section-header", onclick: async () => {
    if (collapsed) { collapsedSections.delete("history"); await loadHistory(); } else collapsedSections.add("history");
    render();
  } }, icon(collapsed ? "chevron-right" : "chevron-down"), h("span", null, "History"), h("span", { class: "spacer" }));
  const list = h("div", { class: "scm-list" });
  if (!collapsed) {
    for (const c of history) {
      const files = expandedCommits.get(c.hash);
      list.append(h("div", { class: "row history-row", title: `${c.subject}\n${c.author}, ${c.date}\n${c.hash}`, onclick: async () => {
        if (files) expandedCommits.delete(c.hash);
        else {
          const out = await g(["-c", "core.quotepath=false", "show", "--name-status", "--format=", c.hash]).catch(() => "");
          expandedCommits.set(c.hash, out.trim().split("\n").filter(Boolean).map((l) => {
            const [st, ...rest] = l.split("\t");
            return { status: st[0], path: rest[rest.length - 1], origPath: rest.length > 1 ? rest[0] : undefined };
          }));
        }
        render();
      } }, icon(files ? "chevron-down" : "chevron-right", "twisty"), icon("git-commit", "row-icon"),
        h("span", { class: "row-label" }, c.subject), h("span", { class: "muted small" }, c.date)));
      if (files) for (const f of files) {
        list.append(h("div", { class: `row scm-row git-${f.status}`, style: "padding-left:36px", onclick: () => openCommitFile(c.hash, f, c.subject) },
          fileIconEl(f.path.split("/").pop()!), h("span", { class: "row-label" }, f.path), h("span", { class: "git-badge" }, f.status)));
      }
    }
    if (!history.length) list.append(h("div", { class: "empty-view small" }, "No commits yet."));
  }
  return h("div", { class: "scm-section" }, header, list);
}

async function show(spec: string): Promise<string> {
  return g(["show", spec]).catch(() => "");
}

async function openChange(c: Change, kind: "staged" | "unstaged") {
  const name = basename(c.path);
  if (kind === "staged") {
    const original = c.status === "A" ? "" : await show(`HEAD:${c.origPath ?? c.path}`);
    const modified = c.status === "D" ? "" : await show(`:${c.path}`);
    await openDiff({ id: `git-staged:${c.path}`, title: `${name} (Index)`, tooltip: `${c.path} — HEAD ↔ Staged`, original, modifiedText: modified, languagePath: c.path,
      actions: [{ label: "Unstage", icon: "remove", run: async () => { await unstage(c); closeDiff(`git-staged:${c.path}`); } }] });
  } else {
    const original = c.status === "?" ? "" : await show(`:${c.path}`);
    const opts = c.status === "D" ? { modifiedText: "" } : { modifiedPath: abs(c.path) };
    await openDiff({ id: `git:${c.path}`, title: `${name} (Working Tree)`, tooltip: `${c.path} — Index ↔ Working Tree`, original, ...opts, languagePath: c.path,
      actions: [
        { label: "Discard", icon: "discard", run: async () => { if (await discard(c)) closeDiff(`git:${c.path}`); } },
        { label: "Stage", icon: "add", primary: true, run: async () => { await saveAll(); await stage(c); closeDiff(`git:${c.path}`); } },
      ] });
  }
}

async function openCommitFile(hash: string, f: Change, subject: string) {
  const original = f.status === "A" ? "" : await show(`${hash}^:${f.origPath ?? f.path}`);
  const modified = f.status === "D" ? "" : await show(`${hash}:${f.path}`);
  await openDiff({ id: `commit:${hash}:${f.path}`, title: `${basename(f.path)} (${hash.slice(0, 7)})`, tooltip: `${f.path} — ${subject}`, original, modifiedText: modified, languagePath: f.path });
}

async function op(args: string[], label?: string) {
  try {
    if (label) { busy = label; render(); }
    const out = await g(args);
    return out;
  } catch (err) {
    toast(String(err), "error");
    return null;
  } finally {
    busy = "";
    await refreshGit();
  }
}

const stage = (c: Change) => op(["add", "--", c.path]);
const unstage = (c: Change) => op(["reset", "-q", "--", c.path]);

async function discard(c: Change): Promise<boolean> {
  if (!(await confirmBox(`Discard changes to ${c.path}? This cannot be undone.`, "Discard", true))) return false;
  if (c.status === "?") await op(["clean", "-f", "--", c.path]);
  else await op(["checkout", "--", c.path]);
  return true;
}

async function discardAll() {
  if (!(await confirmBox(`Discard ALL ${gitState.unstaged.length} unstaged changes, including untracked files? This cannot be undone.`, "Discard All", true))) return;
  await op(["checkout", "--", "."]);
  if (gitState.unstaged.some((c) => c.status === "?")) await op(["clean", "-fd"]);
}

export async function commit(andPush = false) {
  if (!state.root || !gitState.isRepo) return;
  const msg = msgInput.value.trim();
  if (!msg) {
    msgInput.focus();
    toast("Enter a commit message (or click ✨ to generate one).");
    return;
  }
  await saveAll();
  if (!gitState.staged.length) await g(["add", "-A"]).catch(() => null);
  const res = await op(["commit", "-m", msg], "commit");
  if (res !== null) {
    msgInput.value = "";
    msgInput.style.height = "auto";
    toast(res.split("\n")[0] || "Committed", "success");
    if (andPush) await sync("push");
  }
}

export async function sync(kind: "pull" | "push" | "sync" | "fetch") {
  if (!state.root || !gitState.isRepo) return;
  if (kind === "pull" || kind === "sync") {
    if ((await op(["pull", "--no-rebase"], kind)) === null) return;
  }
  if (kind === "push" || kind === "sync") {
    if (!gitState.upstream) {
      // Publishing: don't assume the remote is called "origin" — use the repo's
      // only remote whatever its name; if there is none, say so instead of a
      // cryptic git error.
      let remotes = (await g(["remote"]).catch(() => "")).split("\n").map((r) => r.trim()).filter(Boolean);
      if (!remotes.length) {
        return toast("No remote configured — add one with:\ngit remote add origin <url>", "error", 8000);
      }
      const name = remotes.length === 1 ? remotes[0] : remotes.includes("origin") ? "origin" : null;
      if (!name) {
        return toast(`No upstream and multiple remotes (${remotes.join(", ")}) — run: git push -u <remote> HEAD`, "error", 8000);
      }
      if ((await op(["push", "-u", name, "HEAD"], kind)) === null) return;
    } else if ((await op(["push"], kind)) === null) return;
  }
  if (kind === "fetch") await op(["fetch", "--all", "--prune"], kind);
  toast(kind === "fetch" ? "Fetched" : kind === "pull" ? "Pulled" : kind === "push" ? "Pushed" : "Synced", "success", 2000);
}

export async function checkoutBranch() {
  if (!state.root || !gitState.isRepo) return;
  const out = await g(["branch", "-a", "--format=%(refname:short)"]).catch(() => "");
  const branches = out.split("\n").map((s) => s.trim()).filter((b) => b && !b.endsWith("/HEAD"));
  const items = [
    { label: "Create new branch…", icon: "add", value: "__new" },
    ...branches.map((b) => ({ label: b, icon: b.includes("/") ? "cloud" : "git-branch", description: b === gitState.branch ? "current" : "", value: b })),
  ];
  const chosen = await pick(items, { placeholder: "Select a branch to checkout" });
  if (!chosen) return;
  if (chosen.value === "__new") {
    const name = await inputBox({ title: "New branch name", placeholder: "feature/my-change" });
    if (name) await op(["checkout", "-b", name.trim().replace(/\s+/g, "-")]);
  } else if (chosen.value.startsWith("origin/")) {
    await op(["checkout", "--track", chosen.value]);
  } else await op(["checkout", chosen.value]);
}

export async function generateMessage() {
  if (!state.root || !gitState.isRepo) return;
  let diff = await g(["diff", "--cached", "--no-color"]).catch(() => "");
  if (!diff.trim()) diff = await g(["diff", "--no-color"]).catch(() => "");
  const untracked = gitState.unstaged.filter((c) => c.status === "?").map((c) => c.path);
  if (!diff.trim() && !untracked.length) return toast("No changes to describe.");
  const recent = history.length ? history.slice(0, 8).map((c) => c.subject).join("\n") : await g(["log", "-8", "--format=%s"]).catch(() => "");
  msgInput.value = "Generating…";
  msgInput.disabled = true;
  try {
    const text = await complete({
      model: state.settings["ai.commitModel"],
      messages: [
        { role: "system", content: "You write git commit messages. Output only the commit message: a concise subject line (imperative mood, max ~72 chars), optionally followed by a blank line and a short body of bullet points for non-trivial changes. Match the style of the repository's recent commits if it is consistent. No markdown fences, no preamble." },
        { role: "user", content: `Recent commits:\n${recent}\n\nNew untracked files:\n${untracked.join("\n") || "(none)"}\n\nDiff:\n${diff.slice(0, 40000)}` },
      ],
    });
    msgInput.value = text.trim().replace(/^```\w*\n?|```$/g, "").trim();
  } catch (err) {
    msgInput.value = "";
    toast(`Commit message generation failed: ${err}`, "error");
  } finally {
    msgInput.disabled = false;
    msgInput.dispatchEvent(new Event("input"));
    msgInput.focus();
  }
}

function moreMenu(e: MouseEvent) {
  contextMenu(e.clientX, e.clientY, [
    { label: "Checkout Branch…", icon: "git-branch", action: () => checkoutBranch() },
    { label: "Fetch", icon: "repo-fetch", action: () => sync("fetch") },
    { label: "Pull", icon: "repo-pull", action: () => sync("pull") },
    { label: "Push", icon: "repo-push", action: () => sync("push") },
    "-",
    { label: "Stash Changes", icon: "archive", action: () => op(["stash", "push", "-u"]) },
    { label: "Pop Stash", icon: "unarchive", action: () => op(["stash", "pop"]) },
    "-",
    { label: "Undo Last Commit (keep changes)", icon: "discard", action: async () => { if (await confirmBox("Undo the last commit? Your changes will be kept as staged.", "Undo Commit")) await op(["reset", "--soft", "HEAD~1"]); } },
  ]);
}

export function focusCommitInput() {
  bus.emit("show-view", "git");
  msgInput.focus();
}
