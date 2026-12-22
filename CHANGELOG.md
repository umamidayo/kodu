# Patch notes

All notable changes to Kodu. Each `## [x.y.z]` section becomes the GitHub release notes and shows in Kodu under Help → Patch Notes.

## [0.9.0] - 2026-12-21

**File edits now apply automatically.** The Accept/Reject bar is gone. Open an edit to compare the current file with its contents before that turn, or use **Restore** on your message to undo the turn and later edits. Command approval settings are unchanged.

### Chat
- Use the pencil beside a message to edit it, even while the agent works. **Stop & resend** stops the current run before starting a revised conversation. The original stays in **Chat History**. Resending leaves workspace files as they are.
- Update a follow-up in place if the agent hasn’t picked it up yet.
- Drag empty space in the chat header to move the floating window. Drag a tab label to reorder tabs.
- The activity indicator and timer now align with the composer in both floating and expanded chat.
- Smaller Windows taskbar badges show rounded unread counts and an orange **!** when a decision is needed.

### Images
- Click image previews in chat to enlarge them. **Sent to model** appears after a provider responds to a request containing an image.
- Codex and vision-capable Gateway models can request a project image. Choose **Share image** or **Skip**. Claude Code shows previews when its Read tool returns image data.
- Replies can show local PNG, JPEG, WebP and GIF files inline. Kodu keeps image bytes out of saved chat history.

## [0.8.0] - 2026-12-21

**Before updating from an older version**, let active agents finish and copy any important messages. Kodu imports saved conversations on first launch. It can’t recover messages the previous version never saved.

### Chat history and follow-ups
- Chats now save individually in your Windows local app data folder. Reopen the same project and select **… → Chat History** to find them. Future updates wait for chat saves before installing.
- Send a follow-up while the agent works. It appears immediately and guides the next step. Sending new instructions while a command awaits approval skips that command.
- Press **Tab** to accept a gray suggested follow-up, **Enter** to send it, or **Esc** to dismiss it. Toggle suggestions under **Settings → AI**.

### Progress and notifications
- See the current action, elapsed time, and how long the provider has been silent. Expand the activity row for commands, task updates and results.
- Codex and Gemini chat requests now time out after eight minutes without CLI output by default. Adjust the inactivity limit in **Settings → AI**. Shell command timeouts are reported separately.
- Get Windows notifications and taskbar badges for decisions, finished replies and errors while away from chat. Choose channels and events under **Settings → AI**.

### Subagents and mockups
- Track each Kodu subagent in the **Subagents** list. Stop one independently or continue it with its saved transcript once the chat is idle.
- Web searches no longer cover navigation. Use **Back to chat**, **Esc** or the active chat tab to return to the conversation.
- Open mockup previews beside chat to compare versions, annotate changes and keep the conversation in view.

## [0.7.0] - 2026-12-21

### Design and review in AI Chat
- Try interactive HTML and React mockups in chat. Compare variants and revisions side by side, annotate a detail or choose **Use this design** to prepare an implementation request. Previews start on demand.
- Preview SVG artwork and save it as SVG or PNG. Save generated reports as Markdown, text, CSV or JSON, with PDF and DOCX export for Markdown and text.
- Use `/memory` to keep project decisions, open checks and assumptions across chats. Pin up to four workspace files to include fresh excerpts, including unsaved edits, in future requests.

### Models and usage
- Click **Usage → Check limits** for Claude Code. Supported accounts show remaining usage and reset times in chat. If the CLI doesn't provide a structured report, you can still check in a Claude tab.
- Claude's automatic model choices show the last reported version when available. Pin that version from the model selector.
- Attach images to Codex chat. Images from earlier requests stay with their original provider when you switch.

### Check the result
- Expand **Verification** for commands, exit codes, test counts, diagnostics and saved logs. Background jobs now announce when they finish. Use `/jobs` to inspect or stop them.
- Check a local web preview at different widths, inspect controls, try interactions and review screenshots before sharing them.
- Use `/desktop` to select a running Windows build inside your project. Approve individual checks and disconnect at any time. Use `/video` to inspect a local recording, sample playback timing or attach a frame.
- Use `/dictate` for a spoken draft or `/speak` to read the latest reply aloud with Windows speech support.

### Reliability and performance
- Review a restore before applying it. Kodu checks for conflicts across turns and keeps checkpoints after a failed write so you can retry. Files already restored stay restored.
- Agent searches respect file and folder scope before limiting results. Long file reads resume in order and flag edits between pages.
- Cursor movement avoids repeated index reads and diagnostics scans. With auto-update enabled, local Ollama indexing refreshes when you open a project.
- Concurrent chats keep separate approvals. Changing workspaces stops active chat runs.

## [0.6.0] - 2026-12-21

### Models and usage
- Choose a model version from the chat selector for Agent, Plan or Ask. Enter an exact ID, reuse a recent version or browse suggestions from your installed Codex CLI. Availability depends on your account.
- See which model answered when the provider reports an ID. Hover over the reply heading to compare it with your selection.
- Click the usage indicator beside the model to see Codex limits and reset times, a Gemini CLI usage report when available, a Claude Code shortcut for /usage or your Vercel Gateway balance.

### Chat controls and fixes
- Find Chat History, Send Chat to CLI and Compact Chat under the new … menu. Chat titles have more room in narrow windows.
- Close tabs with × or a middle-click. Closing the last tab hides chat. Saved conversations remain in history, and closed tabs stay closed across workspace reloads.
- Require plan login now pauses Headroom automatically. Retry a failed Claude request without changing your login protection.
- When a CLI model is unavailable, retry once with the same provider's default model without changing your saved selection.

## [0.5.0] - 2026-12-21

### Choose your AI provider
- Open AI → Providers & Settings to choose models for chat, inline edits, commit messages, conflict resolution, summaries and more. Connect Codex, Claude Code or Gemini through their CLIs, use Ollama, or enable Vercel AI Gateway.
- Existing Gateway users keep their saved routes. New installations start with Gateway off. Kodu won't switch providers after a failed request.
- Check available account usage in Settings → Usage & Cost. Require plan login checks Codex and Claude sign-in and blocks Gateway and Gemini requests from Kodu. Provider overages and independent CLI tabs still follow your account settings.
- Open AI → New CLI Tab to choose a provider. Use Send Chat to CLI to review and continue a conversation in that provider's terminal.

### Editor and review
- Hover over an error or warning and choose Fix with AI to send the diagnostic, location and nearby code to Agent chat. Your draft stays intact.
- See unstaged changes beside line numbers and in the minimap. Green marks additions and edits. Red marks deletions.
- Diffs open inline by default. Use the toolbar to switch to side-by-side review.

### New look
- Meet Kodu's new ghost icon in Windows and throughout the editor. Discord Rich Presence now uses the Kodu image with a smaller language badge. If you manage a Discord application, replace its kodu art asset to show the new ghost.

## [0.4.0] - 2026-12-21

### AI provider tabs
- Open Codex, Claude Code and Gemini side by side from the AI menu. Each tab uses the provider's own sign-in, tools and permission prompts.
- Choose AI → Set Up Provider Tabs to check installed tools, open setup guides or specify executable paths. Gemini supports Antigravity CLI and Gemini CLI.

### Editor and chat fixes
- Explorer skips Git-only refreshes. Kodu batches file changes when you return to the IDE and avoids rebuilding tabs for unrelated files.
- Toggle Terminal is first in the Terminal menu. New Terminal opens a single shell even when the panel starts closed.
- The chat meter estimates usage against the model's context window and lists the compaction threshold separately. Reopening chat no longer attaches the same selection repeatedly.

## [0.3.0] - 2026-12-13

### Editor and sidebar
- Review unstaged changes from the top of the editor. Compare syntax-highlighted previous code, move between changes, and revert one change with undo.
- Browse files with language icons, folder counts, and animated editor tabs. Search and Source Control share Explorer's spacing and show clearer counts.
- Keep typing through Git refreshes and use a commit message field that grows with the text.

### Agent chat
- Move, resize, expand, or minimize chat. Search history inside the window and fork a conversation from a message.
- Drag session tabs to reorder them and scroll through open tabs with the mouse wheel. Keep drafts and attachments separate while switching sessions.
- Pause the follow-up queue to edit a message. Save the revision or discard it to keep the original.
- Switch between Agent, Plan, and Ask, attach files, and open Live Preview for tool activity.
- See estimated context use, reported tokens and costs, cache reuse, elapsed time, and recognized test results above the composer.

## [0.2.1] - 2026-11-24

Claude Code startup feedback and a tab fix.

### Claude Code
- **See what the launch is doing.** A new Claude Code tab opens immediately and prints each startup step as it runs: the Claude Code version, the Headroom proxy (with a live seconds counter, since a cold start can take 10–60 s), codebase search, Ponytail, and the total launch time.
- **Clear errors.** If a step fails, the reason is shown in red, with "Press Enter to retry."
- **Tab tooltip** shows which token savers are active once the launch is ready.

### Fixes
- The **X button** on editor tabs works when the tab isn't active. Before, the first click activated the tab, which redrew the tab strip and swallowed the click. Middle-click was unaffected.
- Claude Code's version shows as just the number (e.g. "2.1.331").

## [0.2.0] - 2026-11-21

Claude Code, built into Kodu, plus tools that make it use fewer tokens.

### Claude Code panel
- **The real Claude Code in a Kodu tab.** Press Ctrl+Alt+C, or choose AI → New Claude Code Session. Every Claude Code feature works, because it is Claude Code: slash commands like `/usage`, `/context`, `/rewind` and `/mcp`, plan mode, sub-agents, plugins and permission prompts. Each session gets its own tab, named after what you're working on. Needs the Claude Code CLI and your own Claude login.
- **Claude Code's keys go to Claude Code.** In a session, Ctrl+R (history), Ctrl+J, Ctrl+B, Shift+Tab and Esc reach Claude Code. Only Ctrl+P, Ctrl+Shift+P, Ctrl+Tab, Ctrl+\` and a few view shortcuts stay with Kodu. Shift+Enter adds a new line, and Ctrl+V pastes text or lets Claude Code read an image from the clipboard.
- **Send code to Claude.** Ctrl+Alt+K types the current file, or the selected lines, into the prompt as `@path#L1-3`.
- **Pick up where you left off** with Continue Last Session or Resume a Session… in the command palette. After Claude Code exits, press Enter in its tab to continue.

### Token savers
Set these in Settings → AI → Claude Code. Hover a session's tab to see which ones are active.
- **Codebase search.** When the codebase index is built, Claude Code gets Kodu's semantic `codebase_search`. One search replaces many file searches and reads.
- **Headroom.** Sends Claude Code through a local [Headroom](https://github.com/headroomlabs-ai/headroom) proxy that compresses tool output before it reaches Claude. Install it with `pip install "headroom-ai[proxy]"`. Kodu finds it even when Python's Scripts folder isn't on your PATH, starts the proxy when needed and stops it when Kodu closes. Works with Claude subscription logins.
- **Ponytail.** One switch installs the [Ponytail](https://github.com/DietrichGebert/ponytail) plugin into Claude Code, so it writes no more code than the task needs. Choose lite, full or ultra.

### Claude Code in the chat
- The chat's model dropdown offers **Claude Code · Opus / Sonnet / Haiku** for quick work in Kodu's chat. Edits go to the review bar and checkpoints, commands go through Kodu's approval, and Ask mode stays read-only. For everything else, including plan mode, use the panel.

## [0.1.1] - 2026-11-21

Quality-of-life improvements from other editors.

### Explorer
- **Keyboard navigation.** Ctrl+Right / Right expands a folder and Ctrl+Left / Left collapses it. On a file, Left jumps to its folder, and Ctrl+Left also collapses that folder. Ctrl+Shift+Left collapses everything. Home, End, Page Up and Page Down move the selection, Space previews a file, and typing letters jumps to a matching name.
- **Follows the active file.** Switching tabs selects that file in the explorer and expands its folders. Turn it off in Settings → Editor.
- **Cut, copy, paste and duplicate.** Ctrl+X, Ctrl+C and Ctrl+V work on files and folders, and the right-click menu has Duplicate. A pasted copy gets a free name like "notes copy.txt".

### Editor & tabs
- **Back and Forward** (Alt+Left / Alt+Right, or your mouse's side buttons) return to where you were before jumping to a definition, a search result or another file.
- **Reopen a closed tab** with Ctrl+Shift+T, at the same scroll and cursor position.
- **Alt+1…9** switches to a tab by its position.
- The tab menu adds **Close to the Right**, **Close Saved** and **Keep Open**.
- **Tidier saves.** Saving trims trailing spaces and ends the file with a newline, as one undoable step. Markdown is left alone, because trailing spaces mean a line break there. Both can be turned off in Settings → Editor.
- **Status bar** shows the file's indentation and line endings (click to change or convert them). Click the language name to change the language mode.
- **Every editor action in the command palette**, such as Sort Lines, Transform to Uppercase, Join Lines and Fold All, listed as "Editor: …".

### Terminal
- **Ctrl+click links.** URLs open in your browser, and file paths from error messages (like `src/app.ts:42:7` or `app.tsx(12,5)`) open in the editor at that line.

### Fixes
- The taskbar now always shows the current Kodu icon. Windows used to fall back to an old cached copy after an icon change.
- Duplicating a file or folder in place no longer fails with "Can't copy a folder into itself".
- Added a cover image for Discord Rich Presence.

## [0.1.0] - 2026-11-20

The first public release.

### New
- **Automatic updates.** Kodu checks GitHub for new versions and asks whether to update and restart now or skip for now. Check manually from Settings → About.
- **Guided setup.** New installs get a step-by-step Get Started wizard in plain language. It explains what an API key is and what AI costs, connects your own AI Gateway key, offers a Starter or Power model, walks through the safety nets (review, checkpoints, command approval), and ends with a theme gallery and example prompts to try. Reopen it any time from Help → Get Started.
- **Version and patch notes.** Settings → About shows the version you're running, and this page lists what changed in each release.
- **New app icon.** A minimal "K" mark made from a stem and a code chevron.
- **Discord presence language icons** now use each language's real logo.

### Highlights
- Monaco editor with IntelliSense, multi-cursor, sticky scroll and session restore.
- AI agent chat with Agent, Ask and Plan modes, file review bar, checkpoints, sub-agents and automatic context compaction.
- Ghost-text autocomplete and Ctrl+K inline edits.
- Git panel with diffs, AI commit messages and a merge-conflict resolver.
- Integrated terminals, web preview with console capture, Markdown preview and image viewer.
- Pay-per-token AI through the Vercel AI Gateway, so there's no subscription.
