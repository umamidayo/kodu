# Kodu user guide

[Back to Kodu](../README.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [AI setup](#ai-setup) · [Build from source](development.md)

This guide covers Kodu 0.6.0. Choose **Help → Check for Updates…** to update an older installation.

## Edit and preview

- Press **Ctrl+P** and type a filename, optionally followed by a line number like `agent.ts:42`. Use **Ctrl+Shift+P** to find commands.
- Open **Settings** with **Ctrl+,** to change the theme, text size, minimap, window appearance and terminal profile. Open the command palette and search for `settings.json` for advanced settings.
- Use **Ctrl+Shift+V** to preview HTML or Markdown. For a local development server, select **Open Preview** beside its address in the terminal. The preview console can send errors to AI chat.
- Open an image to zoom, pan or inspect transparency. For Markdown, the preview follows edits and supports tables, task lists and highlighted code blocks.

## Work with AI

**Ctrl+L** opens chat. Use **Shift+Tab** to cycle between modes.

| Mode | What it does |
| --- | --- |
| Ask | Answers questions about the project in read-only mode. |
| Plan | Investigates the code and proposes steps. Edit the plan, save it under `.kodu/plans/` or choose **Build** to start implementation. |
| Agent | Reads and edits files, runs tools and requests command approval. Review the proposed changes before keeping them. |

### Fix an editor error

Hover over an underlined error or warning and select **Fix with AI**, or press **Ctrl+.** at the diagnostic and choose it from Quick Fix. This sends a request to Agent chat immediately. Kodu includes the path, line, column, diagnostic and a small excerpt of the open buffer, including unsaved edits. The provider receives the chat's usual context as well.

If a turn is running, the request joins the queue. It leaves any unsent draft and its attachments alone. Use the problem count in the status bar to jump to a problem or ask the agent to address several at once.

### Give the agent context

- Type `@` in the composer to search for files and folders, drag them in from Explorer, or select code before opening chat. Paste screenshots when using a model with vision support.
- Kodu reads project instructions from `AGENTS.md`, `CLAUDE.md`, `.cursorrules` and `.kodu/rules.md`. Check these files when opening an unfamiliar project.
- Each chat keeps its own history, task queue and checkpoints. Edit, remove or reorder queued prompts. Editing pauses the queue until you finish.
- Close a tab with **×** or a middle-click. Closing the last tab hides chat. Reopen conversations from **… → Chat History**. The same menu contains **Compact Chat** and **Send Chat to CLI**.
- The model selector applies to the active mode. **Auto** uses the CLI default. Names such as **Opus (alias)** can resolve to different versions. A reply shows the model ID reported by the provider when available. Hover over its heading to compare that ID with your selection.
- For CLI providers and Ollama, select **Choose model version…** to pick a recent version or enter an exact model ID. The Codex list includes suggestions from the installed CLI. Your account determines which IDs work. If a version is unavailable, you can retry once with the same provider’s default.
- Click the usage indicator beside the model for details. Codex shows the lowest remaining percentage across its reported windows. Gemini displays the CLI report when available. Claude Code offers a shortcut to check `/usage`. Vercel shows the Gateway credit balance.
- Hover over the context meter to see the estimated token count and compaction threshold. Kodu can summarize older turns as the conversation fills up.
- Enable the optional codebase index and run **Index: Build / Update Codebase Index** for semantic search. Type `@codebase` in chat to attach matching passages.

### Review the result

Use the review bar to inspect each file and accept or reject changes. Switch between inline and side-by-side views in the diff toolbar. **Restore** returns files to the checkpoint for that turn and truncates the conversation. Terminal command side effects fall outside checkpoints.

By default Kodu asks before running shell commands. Choose **Run**, **Skip** or **Always allow this**. Review saved command prefixes with **AI: Manage Command Allowlist…** in the command palette.

### Provider tabs

Open a folder and choose **AI → New CLI Tab…**. Codex, Claude Code and Gemini each use their own CLI login, tools and permissions. For Gemini, Kodu looks for Antigravity CLI first and also supports Gemini CLI. Sessions share the same folder, so coordinate edits if two tools are working on the same files.

**Send Chat to CLI** opens an editable preview of the conversation, plans and workspace references. Choose a provider, wait for its prompt, then click **Paste into prompt** and press Enter. The original conversation stays in Kodu. The handoff leaves out unsent drafts, attachments and raw tool logs.

**Ctrl+Alt+C** opens a Claude Code tab. **Ctrl+Alt+K** inserts a file or selection into a Claude prompt. The command palette also offers **Continue Last Session** and **Resume a Session…**. Claude Code chat can use the codebase index through MCP, [Headroom](https://github.com/headroomlabs-ai/headroom) for local compression and [Ponytail](https://github.com/DietrichGebert/ponytail) for response style.

## Git and the editor

Use **Ctrl+Shift+G** to open Source Control. Stage a file, inspect its diff and write or generate a commit message. For merge conflicts, choose the current, incoming or combined version of each block, or ask AI to resolve it. Mark the file resolved when you're happy with the result.

**Unstaged changes** appear beside line numbers and in the minimap. Green marks additions and edits. Red marks deletions. Kodu compares the active buffer, including unsaved edits, with the Git index. Staging removes those markers. New untracked files show one green range. Large or expensive comparisons are skipped to keep typing responsive.

## Keyboard shortcuts

| Action | Keys | Action | Keys |
|---|---|---|---|
| Quick open | Ctrl+P | Command palette | Ctrl+Shift+P |
| AI chat | Ctrl+L / Ctrl+I | New chat | Ctrl+Shift+L |
| Inline AI edit | Ctrl+K | Search in files | Ctrl+Shift+F |
| Source control | Ctrl+Shift+G | Explorer | Ctrl+Shift+E |
| Terminal | Ctrl+&#96; | New terminal | Ctrl+Shift+&#96; |
| Toggle sidebar | Ctrl+B | Settings | Ctrl+, |
| Save / Save all | Ctrl+S / Ctrl+Alt+S | Close tab | Ctrl+W |
| Go to line | Ctrl+G | Go to symbol | Ctrl+Shift+O |
| Zoom | Ctrl+= / Ctrl+- | Word wrap | Alt+Z |

## AI setup

1. Open **AI → Providers & Settings…** and follow the setup guide for your CLI. Sign in from **AI → New CLI Tab…**. Check which account and billing method the CLI uses.
2. Use **Quick setup** for chat, inline edits, Git and summaries, then customize any feature's provider and model. Autocomplete and embeddings keep their own settings. Choose **First message** for titles to skip the extra request.
3. Check **Settings → Usage & Cost** for available provider usage checks. CLI plans, extra usage and API fees are managed by each provider. **Require plan login** checks Codex and Claude sign-in, pauses Headroom compression, blocks Gemini and Vercel for Kodu requests, and permits Ollama. It cannot cap provider charges or control independent terminal tabs.

Codex and Gemini chat return text one step at a time. Kodu supplies the conversation and allowed tools, then processes requested actions through its existing approval and review flow. Claude Code chat uses its native session. Kodu does not retry a failed request with another provider. Each feature can send its own context to the provider you assign, including chat history for summaries and code for indexing.

For local models, run Ollama on `127.0.0.1:11434` and install the selected models. Codebase search needs an embedding model from Ollama or Gateway. Rebuild the index after switching models.

Vercel AI Gateway is off on fresh installs. Existing configurations with a Gateway key keep their saved routes enabled. To use Gateway, enable it in **Settings → AI**, set a [key](https://vercel.com/ai-gateway) and choose a [model ID](https://vercel.com/ai-gateway/models). Kodu checks `%APPDATA%\Kodu\gateway.key`, then `AI_GATEWAY_API_KEY`, then your user environment in the registry.

The settings file stores CLI IDs such as `codex-cli/default`, `claude-code/sonnet` and `gemini-cli/default`. A model ID like `openai/gpt-5-mini` uses Gateway.

| Setting | Default | Used for |
|---|---|---|
| `ai.chatModel` | `codex-cli/default` | Agent chat |
| `ai.planModel`, `ai.askModel` | (Agent model) | Plan and Ask chat |
| `ai.autocompleteModel` | `ollama/qwen2.5-coder:1.5b` | Ghost-text completions, off by default |
| `ai.editModel`, `ai.commitModel`, `ai.summaryModel`, `ai.mergeModel` | `codex-cli/default` | Ctrl+K edits, commit messages, summaries and conflict resolution, respectively |
| `ai.titleModel` | `local/title` | Chat title from the first message |
| `ai.autoApproveCommands` | `false` | Let the agent run commands without asking (or allow specific commands per repo: the approval dialog has "Always allow this", managed via "AI: Manage Command Allowlist…") |
| `ai.autoSummarize` | `true` | Condense old turns when chats approach the context limit |
| `ai.contextReserve` | `0.6` | Fraction of the model's context window used for prompt + history |
| `ai.maxSteps` | `40` | Initial step budget (tool-call cycles); it auto-extends in chunks while the agent makes progress |
| `ai.maxStepsCeiling` | `200` | Hard cap the step budget may extend to |
| `ai.subagentModel` | (parent chat) | Model for spawned sub-agents |
| `ai.subagentMaxSteps` | `25` | Step cap per sub-agent run |
| `ai.indexEnabled` | `false` | Auto-update the codebase index on file changes |
| `ai.indexModel` | `ollama/embeddinggemma` | Embeddings for the codebase index |
