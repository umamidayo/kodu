# Kodu user guide

[Back to Kodu](../README.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [AI setup](#ai-setup) · [Build from source](development.md)

This guide covers Kodu 0.9.0. Choose **Help → Check for Updates…** to update an older installation.

## Edit and preview

- Press **Ctrl+P** and type a filename, optionally followed by a line number like `agent.ts:42`. Use **Ctrl+Shift+P** to find commands.
- Open **Settings** with **Ctrl+,** to change the theme, text size, minimap, window appearance and terminal profile. Open the command palette and search for `settings.json` for advanced settings.
- Use **Ctrl+Shift+V** to preview HTML or Markdown. For a local development server, select **Open Preview** beside its address in the terminal. The preview console can send errors to AI chat.
- Open an image to zoom, pan or inspect transparency. For Markdown, the preview follows edits and supports tables, task lists and highlighted code blocks.

## Work with AI

**Ctrl+L** opens chat. Use **Shift+Tab** to cycle between modes.

Drag any blank area of the floating chat header to move it. Drag a tab label to reorder tabs.

Use the pencil beside your message to edit it. **Resend** starts a revised conversation from that point. The original stays in **Chat History**, and files stay as they are. During a run, **Stop & resend** stops the current task first. If the agent has yet to pick up your follow-up, **Update follow-up** changes it in place. Press **Esc** to cancel editing.

| Mode | What it does |
| --- | --- |
| Ask | Answers questions about the project in read-only mode. |
| Plan | Investigates the code and proposes steps. Edit the plan, save it under `.kodu/plans/` or choose **Build** to start implementation. |
| Agent | Reads and edits files, runs tools and requests command approval. File edits apply automatically. |

### Follow a running task

After a reply, the composer can show a suggested follow-up in gray. Press **Tab** to turn it into an editable draft, then **Enter** to send it. **Esc** dismisses the suggestion. Turn off **Chat follow-up suggestions** in **Settings → AI**. Suggestions come from the reply or local rules and use no separate model request.

Send a follow-up with **Enter** or the send button while the agent works. It appears in chat immediately. The agent reads it at the next step, after any request or tool already in progress. Sending while a command is awaiting approval skips that request. With an empty composer, the send button becomes **Stop**.

Above the composer, check the current action, elapsed time and how long the provider has been silent. Expand the activity row to inspect individual commands, task updates and results. Approvals and timeout details stay visible when the row is collapsed.

Open **Subagents** to see the status and step count of each Kodu subagent. Select one for its transcript. **Stop** on its row affects only that agent. It leaves completed edits in place. Once the chat is idle, **Continue** resumes with the saved transcript and original model. Select **Back to chat**, press **Esc** in chat or click the active chat tab to return.

### Keep chat history across updates

Reopen the same project and choose **… → Chat History** to find a conversation. On Windows, Kodu saves each chat as a plain JSON file under `%LOCALAPPDATA%\dev.kodu.editor\chats`, grouped by workspace. Keep backups private. They can include prompts, project excerpts and tool output. Image attachments, unsent drafts and full command logs are outside this history.

On first launch, Kodu imports existing chats from local browser storage. It removes a project's old history only after the import succeeds. If a history save fails, Kodu warns you and pauses installation of in-app updates. Resolve the error and retry. An update ends running agents, so let them finish first.

### Alerts and timeouts

Under **Settings → AI**, choose Windows notifications and the taskbar badge independently. Both start enabled for decisions and completed turns, including errors. Alerts appear when you're away from the conversation. The badge shows **!** for decisions or a count of unread chats. Click a Windows notification to open its chat while Kodu is running. Windows notification settings also apply.

Codex and Gemini chat requests time out after eight minutes without CLI output by default. Each new output resets the timer. Set **CLI inactivity timeout** to 1–30 minutes to adjust it. Shell commands have their own limits. Check whether a timed-out command is still running before trying again.

### Fix an editor error

Hover over an underlined error or warning and select **Fix with AI**, or press **Ctrl+.** at the diagnostic and choose it from Quick Fix. This sends a request to Agent chat immediately. Kodu includes the path, line, column, diagnostic and a small excerpt of the open buffer, including unsaved edits. The provider receives the chat's usual context as well.

If a turn is running, the request joins the queue. It leaves any unsent draft and its attachments alone. Use the problem count in the status bar to jump to a problem or ask the agent to address several at once.

### Give the agent context

- Type `@` in the composer to search for files and folders, drag them in from Explorer, or select code before opening chat. Paste screenshots when using a model with vision support.
- Click a chat image to enlarge it. **Sent to model** indicates that the provider returned a response to a request with an image. A preview in a reply can also be a local file reference. Kodu does not fetch remote Markdown images.
- Codex and Gateway models with vision support can request a workspace image. **Share image** sends it for the next step. **Skip** declines. Claude Code uses its own Read tool. Kodu shows inline previews when Claude returns image data. Chat history keeps file names without saving image bytes.
- Kodu reads project instructions from `AGENTS.md`, `CLAUDE.md`, `.cursorrules` and `.kodu/rules.md`. Check these files when opening an unfamiliar project.
- Each chat keeps its own history and checkpoints. Regular follow-ups go directly into the conversation. Editor fixes and older queued tasks still have queue controls.
- Close a tab with **×** or a middle-click. Closing the last tab hides chat. Reopen conversations from **… → Chat History**. The same menu contains **Compact Chat** and **Send Chat to CLI**.
- The model selector applies to the active mode. **Auto** follows the CLI default. **Opus (auto)** lets Claude Code choose the Opus release. **Last** shows the version Claude most recently reported for that selection. Hover over a reply heading to compare the reported ID with your selection.
- For CLI providers and Ollama, select **Choose model version…** to pick a recent version or enter an exact model ID. The Codex list includes suggestions from the installed CLI. Your account determines which IDs work. If a version is unavailable, you can retry once with the same provider’s default.
- Click the usage indicator beside the model for details. Codex shows the lowest remaining percentage across its reported windows. Gemini displays the CLI report when available. For Claude, select **Check limits** to run `/usage` through your CLI. When the account and CLI return a structured report, Kodu displays remaining usage and reset times. Otherwise use **Open CLI**. Vercel shows the Gateway credit balance.
- Hover over the context meter to see the estimated token count and compaction threshold. Kodu can summarize older turns as the conversation fills up.
- Run **Index: Build / Update Codebase Index** for semantic search. With auto-update enabled, Kodu refreshes a local Ollama index on project open and updates the configured index after file changes. Remote indexing sends code to the selected provider. Type `@codebase` to attach matching passages. Agent searches can target a file or folder. When semantic search is unavailable, the agent can fall back to local text search for identifiers. Long file reads return consecutive pages and detect changes between reads.
- Type `/memory` to save project decisions, open checks and assumptions on this device. Pin up to four workspace files to include refreshed excerpts in future turns, including any unsaved edits. Forgetting notes and unpinning files affects future requests. Existing chats retain their history.

### Compare designs and share reports

Try asking **Show three interactive mockups of a screenshot gallery in one chat card**. Click a variant or **Preview** to open a pane beside chat. On narrow windows the preview appears above chat. HTML and React previews run in isolated frames with external resources blocked. Use **View code** to inspect the source, **Compare with** to compare variants or earlier revisions, and **Expand** for more space. **Annotate** lets you point to a spot in a preview and describe a change.

**Use this design** attaches that revision to an editable draft. Review the draft and send it in Agent mode when you want the implementation. Previews stay in chat until you save a copy or ask for project edits. Designs over 60,000 characters need a shorter revision or a saved file for handoff.

You can also ask for a downloadable Markdown, text, CSV or JSON report. Markdown and text cards offer local PDF and DOCX export. Ask for static SVG artwork to preview and revise vector designs, then save an SVG or PNG. A saved HTML file runs outside Kodu’s preview restrictions when opened directly.

### Review the result

Open a file edit in the chat to compare the current file with its contents before that turn. **Restore** lists the files affected by that message and later turns. Choose **View diff** to inspect a change, save or discard unsaved edits and confirm each conflict. A successful restore removes those turns. If a write fails, previously restored files stay restored and the chat keeps the checkpoints for a retry. Terminal command side effects fall outside checkpoints.

Expand **Verification** to review commands, exits, recognized test counts, diagnostics and browser or desktop actions. Mark your own manual check separately. Kodu keeps up to 256 recent large tool outputs per workspace locally, with a 96,000-character limit per saved log. Use `/jobs` to check or stop background jobs during the current app session.

### Inspect a preview, window or recording

- In a local web preview, inspect page structure or capture the viewport. Kodu can request approval for snapshots, clicks, text entry, scrolling and screenshots at mobile, tablet or laptop widths. A screenshot stays local until you attach it to a draft and send it. Codex and Claude accept image attachments, as do Gateway models with vision support. Text snapshots also work with text-only providers.
- On Windows, start a development build, type `/desktop` and choose its running executable inside this workspace. Select its window to inspect accessible controls or capture just that window. Each AI request needs approval, including invoking a control. Use **Stop** to interrupt the helper and **Disconnect** to end access. A control invocation alone cannot confirm that a global hotkey worked.
- Use `/video` to select a local recording, sample playback timing or attach a paused frame. Media timestamps and playback drops describe the recording and playback environment. Measuring the game itself requires separate instrumentation.
- Use `/dictate` for a single phrase with Windows speech recognition. Check the draft before sending. Use `/speak` to read the latest response with a local voice and repeat the command to stop. These commands depend on installed speech and language support.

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
