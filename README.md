<p align="center">
  <img src="assets/github-banner.png" width="100%" alt="Kodu — a smiling ghost beside the Kodu wordmark">
</p>

<p align="center">
  <strong>A Windows code editor with AI chat, Git and your favorite coding agents in one workspace.</strong>
</p>

<p align="center">
  <a href="https://github.com/umamidayo/kodu/releases/latest"><img src="assets/download-windows.svg" width="292" alt="Download Kodu for Windows x64"></a>
</p>

<p align="center">
  <a href="docs/guide.md">User guide</a> &nbsp; · &nbsp;
  <a href="docs/guide.md#ai-setup">AI setup</a> &nbsp; · &nbsp;
  <a href="CHANGELOG.md">Release notes</a> &nbsp; · &nbsp;
  <a href="docs/development.md">Build from source</a>
</p>

## Get started

1. **Install Kodu.** Open the [latest release](https://github.com/umamidayo/kodu/releases/latest) and run the Windows installer ending in `_x64-setup.exe`. It installs for your Windows account.
2. **Open a project.** Choose **File → Open Folder** and press <kbd>Ctrl</kbd> + <kbd>P</kbd> to jump to a file.
3. **Choose your AI tools.** Open the **AI** menu to start a Codex, Claude Code or Gemini tab. Sign in with that provider, or skip setup and start editing.

Kodu checks for updates automatically. You can also check under **Settings → About**.

## Inside the editor

| Workspace | What you can do |
| --- | --- |
| **Code** | Navigate symbols, edit with multiple cursors and preview Markdown or a local web app as you work. |
| **Chat** | Ask a question about selected code, plan a change or have an agent implement it. Review edits file by file and restore a checkpoint if needed. |
| **Terminal** | Run PowerShell, Command Prompt, Git Bash or WSL alongside your coding agents. Each agent tab keeps its own session. |
| **Git** | Inspect unstaged changes, resolve conflicts, generate a commit message and push from Source Control. |

### New in 0.5.0

- **Fix with AI** sends an underlined error or warning and nearby code straight to Agent chat.
- **Per-feature providers** let you use different models for chat, inline edits, commit messages and more. [See the provider options](docs/guide.md#ai-setup).
- **Send Chat to CLI** lets you review a conversation before continuing it in a provider tab.
- **Change markers** show additions, edits and deletions beside line numbers and in the minimap.

## Shortcuts

| Action | Shortcut | Action | Shortcut |
| --- | --- | --- | --- |
| AI chat | <kbd>Ctrl</kbd> + <kbd>L</kbd> | Inline edit | <kbd>Ctrl</kbd> + <kbd>K</kbd> |
| Quick open | <kbd>Ctrl</kbd> + <kbd>P</kbd> | Command palette | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd> |
| Source Control | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>G</kbd> | Preview | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>V</kbd> |

[All shortcuts](docs/guide.md#keyboard-shortcuts) · [Report a bug](https://github.com/umamidayo/kodu/issues) · [Report a vulnerability privately](SECURITY.md)

---

<p align="center">
  <img src="src-tauri/icons/64x64.png" width="32" alt="Kodu ghost"><br>
  <sub>Built with Tauri, Rust, TypeScript and Monaco</sub>
</p>
