# Building Kodu on Windows

Install Node.js 22.12 or later, stable Rust, Visual Studio C++ Build Tools and the WebView2 runtime. Run the following commands from the repository root.

```powershell
npm ci
npm run tauri dev                      # run with hot reload
npm run tauri dev -- -- G:\some\folder # open a folder on launch
npm run tauri build                    # optimized build + installer in src-tauri\target\release\bundle\nsis
```

## Checking changes

```powershell
npm run build
node --experimental-strip-types --test scripts/test-chat-handoff.mjs scripts/test-providers.mjs
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
```

The provider tests use simulated CLI responses and require no account credentials.

## Releasing

Releases are built by GitHub Actions ([.github/workflows/release.yml](../.github/workflows/release.yml)) when a `v*.*.*` tag is pushed. The workflow builds the NSIS installer, signs it for the updater, and publishes a GitHub release with `latest.json`, which installed copies poll.

1. Add a `## [x.y.z] - YYYY-MM-DD` section at the top of `CHANGELOG.md`. It becomes the release notes and the in-app patch notes.
2. `npm run release -- x.y.z` bumps the version in `package.json`, `tauri.conf.json`, `Cargo.toml` and the lockfiles.
3. `git commit -am "Release vx.y.z"`, `git tag vx.y.z`, `git push && git push origin vx.y.z`.

Update signing uses a minisign key pair. The public key is in `tauri.conf.json`. The private key must never be committed: keep it at `~/.tauri/kodu.key` and in the repository secret `TAURI_SIGNING_PRIVATE_KEY`. If it's lost, existing installs can't verify new updates, so back it up somewhere safe.

## Discord art assets

Use [kodu.png](../assets/discord/kodu.png) as your Discord application icon and upload it under **Rich Presence → Art Assets** with the key `kodu`. The ghost is the large presence image. When you share the filename, the language appears as a smaller badge. Upload the language PNGs from `assets/discord/` with their existing names. [cover.png](../assets/discord/cover.png) is the optional 1024×576 cover.

The banner generator uses [the original wordmark](../assets/discord/artwork/banner.png) and the file-type artwork for both the Discord cover and [GitHub header](../assets/github-banner.png).

To regenerate desktop and Discord icons from the transparent [source PNG](../src-tauri/icon.png), run these commands in PowerShell from the repository root.

```powershell
npx tauri icon src-tauri/icon.png -o src-tauri/target/desktop-icons
Get-ChildItem -LiteralPath src-tauri/target/desktop-icons -File | Copy-Item -Destination src-tauri/icons
npm run discord-assets
```

## Layout

```
src-tauri/src/   Rust backend
  fs.rs          file system commands, workspace file listing (.gitignore-aware)
  search.rs      project-wide search (ripgrep's `ignore` walker + regex)
  pty.rs         terminals (portable-pty)
  git.rs         git + shell command runner
  ai.rs          Vercel AI Gateway proxy and local Ollama requests
  agent_cli.rs   provider CLI discovery, requests and account checks
  watch.rs       file watcher → `fs-changed` events
  index.rs       codebase index (chunks, embeddings, cosine search)
src/             TypeScript front end (no framework)
  main.ts        layout, status bar, commands, keybindings
  editor.ts      Monaco, tabs, models, diff views
  agent.ts       AI chat/agent loop, tools, change review, sub-agents
  summarize.ts   context compaction for long chats
  problems.ts    Monaco diagnostics, Fix with AI and the problems picker
  providers.ts   provider IDs and feature settings
  providerRequests.ts / providerProtocol.ts   CLI requests, replies and tool calls
  checkpoints.ts per-turn file snapshots with restore
  mergeConflicts.ts  conflict parser, CodeLens resolver, AI merge
  indexer.ts     codebase index control (build/search/clear UI)
  aiEditor.ts    autocomplete + Ctrl+K inline edit
  updates.ts     auto-update notification + patch notes tab
  onboarding.ts  first-run Get Started page
  explorer.ts / search.ts / git.ts / terminal.ts / palette.ts
```
