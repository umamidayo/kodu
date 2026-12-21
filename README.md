# Kodu

A fast, AI-native code editor for Windows. Built with Tauri (Rust) + Monaco (the VS Code editor) and powered by the Vercel AI Gateway, so you pay per token for exactly what you use, with no subscription.

## Install

Download **`Kodu_x.y.z_x64-setup.exe`** from the [latest release](https://github.com/umamidayo/kodu/releases/latest) and run it. Kodu installs for your user account, so no admin rights are needed.

Kodu updates itself. When a new release is out you get a notification with **Update & restart** or **Skip for now**. You can also check manually in Settings → About, which shows the version you're running. **Help → Patch Notes** lists what changed in each version ([CHANGELOG.md](CHANGELOG.md)).

On first launch, a **Get Started** page walks you through adding your own AI key, picking models and a theme, and optional Discord presence. Reopen it any time with **Help → Get Started**. Kodu ships with no API keys. Yours is stored on your PC only (see [AI setup](#ai-setup)).

**Settings** (Ctrl+, or the gear): a real settings page with Usage & Cost, Appearance, Editor, Terminal and AI sections. The Usage tab shows your session spend, lifetime spend and remaining gateway credit, plus a per-model table (calls, latency, tokens/s, spend). `settings.json` is still openable for advanced keys ("Preferences: Open settings.json (Advanced)").

## Features

**Editor**: Monaco with IntelliSense for JS/TS/JSON/CSS/HTML, syntax highlighting for ~80 languages (Lua/Luau included), multi-cursor, sticky scroll, bracket colorization, minimap, find/replace, go to symbol, format document, preview tabs, breadcrumbs, session restore, auto-reload when files change on disk.

**AI agent chat** (Ctrl+L)
- *Agent* mode reads, searches, edits files and runs commands. *Ask* mode is read-only. **Shift+Tab** cycles modes.
- *Plan* mode researches the code (read-only) and proposes a plan card: **Build** it (switches to Agent and tracks progress with a live task checklist), **Edit** the plan text, **Regenerate** it, save it to `.kodu/plans/`, or just reply to revise it (v1 → v2 …). A **model dropdown next to Build** picks which model implements the plan (remembered per workspace; "Browse all models…" opens the full picker).
- Every terminal command needs your approval: **Run**, **Skip**, or **Always allow this** to whitelist that command prefix for the current repository (manage the list via "AI: Manage Command Allowlist…" in the palette). Timed-out commands keep running in the background (dev servers stay up) and their output still reaches the agent.
- Every file the agent touches lands in a **review bar**. Changes open inline by default. Use the diff toolbar to switch to side-by-side view. Accept or reject changes per file or all at once.
- **Checkpoints:** every user message with agent work gets a Restore action; it reverts the files the agent changed (including agent-created files), truncates the chat back to that point, and warns if you edited a file by hand since. Terminal-command side effects aren't captured.
- **Sub-agents:** the agent can delegate to `spawn_agent` sub-agents ("explore" research, or "general" which may edit but can't run commands). Explore sub-agents run in parallel; each has a fresh context and its own card you can expand to watch live.
- **Context compaction (automatic):** as a chat approaches the model's context limit, older tool-call groups are summarized into a rolling summary and the request is compacted — no button needed; it happens before any request that would overflow, even mid-run (the context meter turns amber near the threshold, red when compaction is imminent). "Compact chat now" still exists for forcing it early.
- **Context meter:** a radial gauge in the composer bar shows how full the model's context window is; hover it for the exact token count and a warning as it nears the auto-summarization threshold.
- **Problems:** a `get_problems` tool surfaces Monaco diagnostics, and the agent checks files after editing them. The status-bar error/warning count opens a problems list with "Fix with AI".
- **Codebase index** (opt-in): embed the workspace with an embedding model and the agent gets `codebase_search` for semantic questions; type `@codebase` in the chat to attach top hits. Auto-updates on file changes when enabled (`ai.indexEnabled`, "Index: Build / Clear" in the palette).
- Live task checklist (`todo_write`): if the agent stops while tasks are still open, it is automatically nudged (up to 3 times) to continue until the list is done. Internal continue-prompts show as a muted "Auto-continued" line, never as your own message.
- **Web search:** the agent can search the web (DuckDuckGo, no API key) with `web_search` and read pages with `web_fetch` — for current docs, library versions, release notes or unfamiliar errors. It cites URLs it used.
- Attach context like Cursor: type `@` to search files and folders (`@/` or `@src/` to browse; Tab opens a folder, Enter attaches), drag files/folders from the explorer or Windows onto the chat, or paste (files copied with Ctrl+C in the explorer or in Windows, and screenshots). Images go to models with vision; folders are sent as a file tree. Ctrl+L with a selection attaches it.
- The **last chat for each workspace reopens** when you reload or restart Kodu, and interrupted runs are repaired automatically.
- **Chat tabs:** the chat panel has a tab strip — click to switch between recent chats, **+** (or Ctrl+Shift+L) opens a new one, **×** closes a tab (the chat is kept in history unless empty). Each tab keeps its own queue, checkpoints and summary; switching resumes that chat's queue. The running tab shows a ● marker.
- **Message queue (Cursor-style):** send while the agent is busy and the message is queued; queued prompts run one after another when the current turn ends. Each entry can be reordered, edited (editing pauses the queue until you save or send), removed, or sent immediately ahead of the rest.
- Honors `AGENTS.md`, `CLAUDE.md`, `.cursorrules` or `.kodu/rules.md` in your project.
- Shows the exact cost of every response and per chat. Chats are saved per workspace.
- **Model browser** (status-bar model name, or "Browse all models…" in the chat dropdown): compare price, estimated cost per use, context size, capabilities, your measured speed, and whether your account can use each model. Star favorites for the dropdown; Agent, Plan, Ask, autocomplete and inline edit each remember their own model.

**Provider tabs** let you work with Codex, Claude Code and Gemini side by side in one workspace. Open **AI → Set Up Provider Tabs…** to check which command-line tools Kodu found, open the setup guides or specify an executable path. For Gemini, Kodu looks for Google Antigravity CLI first and also supports Gemini CLI.

Open a folder, choose **AI → New CLI Tab…**, then pick Codex, Claude Code or Gemini. Follow the sign-in prompts in the tab. Each provider handles its own login, billing, tools and permission prompts. These tabs work without a Vercel AI Gateway key. Kodu’s chat checkpoints and approval settings apply only to Kodu chat. Each tab starts a separate process in the same folder, so coordinate edits if two sessions work on the same files.

**Send Chat to CLI** in the chat header or AI menu opens an editable preview. Review the conversation, proposed plans and workspace references, then choose a provider. Once its input prompt is ready, click **Paste into prompt** and press Enter to submit. This transfers a snapshot. It leaves the original chat intact and skips raw tool logs, attachments and unsent drafts. Long conversations keep the opening and recent messages with an omission marker. The command palette (Ctrl+Shift+P) still offers individual provider actions, review commands and AI settings.

**Claude Code shortcuts** include **Ctrl+Alt+C** for a new tab and **Ctrl+Alt+K** to insert the current file or selected lines into a Claude prompt as `@path#L1-3`. Shift+Enter adds a new line. Ctrl+V pastes text or lets Claude Code read a clipboard image. Use **Continue Last Session** or **Resume a Session…** from the AI menu to revisit previous work. After Claude Code exits, Enter in the tab continues the session. Hover over the tab to see which token savers are active.

**Claude Code in the chat** (lighter): the chat's model dropdown also offers **Claude Code · Opus / Sonnet / Haiku**. Those turns run through `claude` headless with your own Claude login or key, but still use Kodu's UI: tool cards, the review bar and checkpoints for edits, Kodu's command approval and allowlist, plan cards in Plan mode, and Ask mode stays read-only. Each chat resumes its Claude session. Token savers (Settings → AI → Claude Code), used by both the panel and the chat:
- *Codebase index over MCP*: when the codebase index is built, Claude Code gets `mcp__kodu__codebase_search`, one semantic search instead of many Grep/Read calls.
- *Headroom*: routes requests through a local [Headroom](https://github.com/headroomlabs-ai/headroom) proxy (`pip install "headroom-ai[proxy]"`) that compresses tool output. Kodu starts it for you.
- *Ponytail*: installs the [Ponytail](https://github.com/DietrichGebert/ponytail) plugin so the agent writes no more code than needed (lite / full / ultra).

**Web preview** (Ctrl+Shift+V, right-click an `.html` file → Open Preview, or the "Open Preview" button Kodu shows when a dev server prints its `localhost` address in the terminal): opens as an editor tab with address bar, back/forward, viewport sizes and a console. Plain sites are served from the workspace and reload on save; dev servers (Vite, Next, …) are proxied so their console output is captured too. **Fix with AI** sends console errors to the agent, which can also open the preview and read its console itself.

**Image viewer**: image files (png, jpg, gif, webp, svg, …) open in a tab with Fit/100%/Ctrl+wheel zoom, size info and a transparency checkerboard.

**Markdown preview** (Ctrl+Shift+V or the "Preview" button in the path bar of a `.md` file): GitHub-style rendering in an editor tab that updates as you type, with tables, task lists, highlighted code, images, `#section` links and links to other docs. Raw HTML is sanitized (no scripts, event handlers or iframes).

**AI in the editor**
- Ghost-text autocomplete (Tab to accept), using `mistral/codestral` by default (about $0.00002 per suggestion).
- **Ctrl+K** inline edit/generate, shown as a diff you accept or reject.

**Git**: status, stage/unstage/discard per file, side-by-side diffs, commit / commit & push, AI commit messages (✨), pull/push/sync/fetch, branch checkout/create, stash, undo last commit, commit history with per-file diffs, file decorations in the explorer, **merge-conflict resolver** (conflict files open in the editor with Accept Current/Incoming/Both, Compare and Resolve-with-AI actions on each block, plus Accept-all-ours/theirs and Mark-as-Resolved in the Source Control panel).

**Also**: File → New Window (Ctrl+Shift+N) for multiple instances, window size/position/maximized state remembered between launches, integrated terminals with auto-detected profiles (Windows PowerShell, PowerShell 7, Command Prompt, Git Bash, WSL; pick from the ▾ next to + or the Terminal menu, and set a default), color themes + window transparency/blur, project-wide search & replace (regex, case, include filter), fuzzy quick-open (Ctrl+P, `file:42` jumps to a line), command palette, light/dark themes, resizable panels, `kodu <folder>` from the command line.

## Keyboard shortcuts

| Action | Keys | Action | Keys |
|---|---|---|---|
| Quick open | Ctrl+P | Command palette | Ctrl+Shift+P |
| AI chat | Ctrl+L / Ctrl+I | New chat | Ctrl+Shift+L |
| Inline AI edit | Ctrl+K | Search in files | Ctrl+Shift+F |
| Source control | Ctrl+Shift+G | Explorer | Ctrl+Shift+E |
| Terminal | Ctrl+` | New terminal | Ctrl+Shift+` |
| Toggle sidebar | Ctrl+B | Settings | Ctrl+, |
| Save / Save all | Ctrl+S / Ctrl+Alt+S | Close tab | Ctrl+W |
| Go to line | Ctrl+G | Go to symbol | Ctrl+Shift+O |
| Zoom | Ctrl+= / Ctrl+- | Word wrap | Alt+Z |

## AI setup

Kodu reads your Vercel AI Gateway key from (in order) `%APPDATA%\Kodu\gateway.key`, the `AI_GATEWAY_API_KEY` environment variable, or your user environment in the registry. Set or replace it on the **Get Started** page or with **AI: Set API Key** in the command palette. Create a key at [vercel.com/ai-gateway](https://vercel.com/ai-gateway).

Models are any [AI Gateway model id](https://vercel.com/ai-gateway/models). Change the chat model from the picker under the chat box. Set the others in Settings (Ctrl+,):

| Setting | Default | Used for |
|---|---|---|
| `ai.chatModel` | `openai/gpt-5-mini` | Agent / Ask chat |
| `ai.autocompleteModel` | `mistral/codestral` | Ghost-text completions |
| `ai.editModel` | `openai/gpt-5-mini` | Ctrl+K edits, commit messages, chat summaries, conflict resolution |
| `ai.autoApproveCommands` | `false` | Let the agent run commands without asking (or allow specific commands per repo: the approval dialog has "Always allow this", managed via "AI: Manage Command Allowlist…") |
| `ai.autoSummarize` | `true` | Condense old turns when chats approach the context limit |
| `ai.contextReserve` | `0.6` | Fraction of the model's context window used for prompt + history |
| `ai.maxSteps` | `40` | Tool-call steps per agent run |
| `ai.maxSteps` | `40` | Initial step budget (tool-call cycles); it auto-extends in chunks while the agent makes progress |
| `ai.maxStepsCeiling` | `200` | Hard cap the step budget may extend to |
| `ai.subagentModel` | (agent model) | Model for spawned sub-agents |
| `ai.subagentMaxSteps` | `25` | Step cap per sub-agent run |
| `ai.indexEnabled` | `false` | Auto-update the codebase index on file changes |
| `ai.indexModel` | `openai/text-embedding-3-small` | Embeddings for the codebase index |

> **Free tier:** Vercel's free credits only allow some models (e.g. `openai/gpt-5-mini`, `mistral/codestral`, `moonshotai/kimi-k2`, `zai/glm-4.6`). Claude, Gemini and the larger GPT models need a paid top-up, after which you can switch to e.g. `anthropic/claude-sonnet-5.5`.

## Development

Prerequisites: Node 20+, Rust (stable), Visual Studio C++ build tools, WebView2 (bundled with Windows 10/11).

```powershell
npm install
npm run tauri dev                      # run with hot reload
npm run tauri dev -- -- G:\some\folder # open a folder on launch
npm run tauri build                    # optimized build + installer in src-tauri\target\release\bundle\nsis
```

### Releasing

Releases are built by GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) when a `v*.*.*` tag is pushed. The workflow builds the NSIS installer, signs it for the updater, and publishes a GitHub release with `latest.json`, which installed copies poll.

1. Add a `## [x.y.z] - YYYY-MM-DD` section at the top of `CHANGELOG.md`. It becomes the release notes and the in-app patch notes.
2. `npm run release -- x.y.z` bumps the version in `package.json`, `tauri.conf.json`, `Cargo.toml` and the lockfiles.
3. `git commit -am "Release vx.y.z"`, `git tag vx.y.z`, `git push && git push origin vx.y.z`.

Update signing uses a minisign key pair. The public key is in `tauri.conf.json`. The private key must never be committed: keep it at `~/.tauri/kodu.key` and in the repository secret `TAURI_SIGNING_PRIVATE_KEY`. If it's lost, existing installs can't verify new updates, so back it up somewhere safe.

### Discord art assets

`npm run discord-assets` renders `assets/discord/*.png` (512×512) from the logos in `assets/discord/logos/` and `src-tauri/icon.svg`, plus `cover.png` (1024×576) for the application's Rich Presence cover image. Upload the icons with the same file names under your Discord application → Rich Presence → Art Assets. After changing `src-tauri/icon.svg`, also run `npx tauri icon src-tauri/icon.svg` and delete the generated `android/` and `ios/` folders.

### Layout

```
src-tauri/src/   Rust backend
  fs.rs          file system commands, workspace file listing (.gitignore-aware)
  search.rs      project-wide search (ripgrep's `ignore` walker + regex)
  pty.rs         terminals (portable-pty)
  git.rs         git + shell command runner
  ai.rs          Vercel AI Gateway proxy (streaming); the API key never reaches the web view
  watch.rs       file watcher → `fs-changed` events
  index.rs       codebase index (chunks, embeddings, cosine search)
src/             TypeScript front end (no framework)
  main.ts        layout, status bar, commands, keybindings
  editor.ts      Monaco, tabs, models, diff views
  agent.ts       AI chat/agent loop, tools, change review, sub-agents
  summarize.ts   context compaction for long chats
  problems.ts    Monaco diagnostics + get_problems tool + problems quick-pick
  checkpoints.ts per-turn file snapshots with restore
  mergeConflicts.ts  conflict parser, CodeLens resolver, AI merge
  indexer.ts     codebase index control (build/search/clear UI)
  aiEditor.ts    autocomplete + Ctrl+K inline edit
  updates.ts     auto-update notification + patch notes tab
  onboarding.ts  first-run Get Started page
  explorer.ts / search.ts / git.ts / terminal.ts / palette.ts
```
