// Colored file and folder icons, drawn as small inline SVGs so they stay crisp at any zoom.

type Icon = { badge: string; color: string; text?: string } | { glyph: string; color: string };

const badge = (text: string, color: string, textColor = "#fff"): Icon => ({ badge: text, color, text: textColor });
const glyph = (codicon: string, color: string): Icon => ({ glyph: codicon, color });

const BY_EXT: Record<string, Icon> = {
  ts: badge("TS", "#3178c6"), mts: badge("TS", "#3178c6"), cts: badge("TS", "#3178c6"),
  tsx: badge("TSX", "#2f74c0"), jsx: badge("JSX", "#d4a72c", "#1f1f1f"),
  js: badge("JS", "#f1dd35", "#1f1f1f"), mjs: badge("JS", "#f1dd35", "#1f1f1f"), cjs: badge("JS", "#f1dd35", "#1f1f1f"),
  luau: badge("LU", "#00a2ff"), lua: badge("LUA", "#3b3fa8"),
  rbxl: badge("RB", "#e2231a"), rbxlx: badge("RB", "#e2231a"), rbxm: badge("RB", "#e2231a"), rbxmx: badge("RB", "#e2231a"),
  rs: badge("RS", "#dea584", "#1f1f1f"), py: badge("PY", "#3776ab"), go: badge("GO", "#00add8"),
  cs: badge("C#", "#68217a"), cpp: badge("C++", "#00599c"), cc: badge("C++", "#00599c"), hpp: badge("H++", "#7a5aa6"),
  c: badge("C", "#555fa5"), h: badge("H", "#7a5aa6"), java: badge("JV", "#b07219"), kt: badge("KT", "#a97bff"),
  swift: badge("SW", "#f05138"), rb: badge("RB", "#cc342d"), php: badge("PHP", "#777bb4"), dart: badge("DA", "#0175c2"),
  gd: badge("GD", "#478cbf"), zig: badge("ZIG", "#ec915c", "#1f1f1f"), sql: badge("SQL", "#e38c00"),
  html: badge("<>", "#e34c26"), htm: badge("<>", "#e34c26"), vue: badge("V", "#41b883"), svelte: badge("S", "#ff3e00"), astro: badge("A", "#ff5d01"),
  css: badge("#", "#663399"), scss: badge("S", "#c6538c"), sass: badge("S", "#c6538c"), less: badge("L", "#1d365d"),
  json: badge("{}", "#cbcb41", "#1f1f1f"), jsonc: badge("{}", "#cbcb41", "#1f1f1f"), json5: badge("{}", "#cbcb41", "#1f1f1f"),
  yaml: badge("YML", "#cb171e"), yml: badge("YML", "#cb171e"), toml: badge("TML", "#9c4221"), xml: badge("XML", "#0060ac"), ini: glyph("settings", "#6d8086"),
  md: glyph("markdown", "#519aba"), mdx: glyph("markdown", "#f9ac00"), txt: glyph("file", "#a0a0a0"), log: glyph("output", "#8a8a8a"),
  sh: badge("$", "#4eaa25"), bash: badge("$", "#4eaa25"), ps1: badge(">_", "#2671be"), psm1: badge(">_", "#2671be"), bat: badge(">_", "#c1f12e", "#1f1f1f"), cmd: badge(">_", "#c1f12e", "#1f1f1f"),
  png: glyph("file-media", "#a074c4"), jpg: glyph("file-media", "#a074c4"), jpeg: glyph("file-media", "#a074c4"), gif: glyph("file-media", "#a074c4"),
  webp: glyph("file-media", "#a074c4"), ico: glyph("file-media", "#a074c4"), bmp: glyph("file-media", "#a074c4"), svg: badge("SVG", "#ffb13b", "#1f1f1f"),
  mp3: glyph("unmute", "#e91e63"), wav: glyph("unmute", "#e91e63"), ogg: glyph("unmute", "#e91e63"), mp4: glyph("device-camera-video", "#ff7043"),
  ttf: badge("F", "#ec407a"), otf: badge("F", "#ec407a"), woff: badge("F", "#ec407a"), woff2: badge("F", "#ec407a"),
  zip: glyph("file-zip", "#afb42b"), "7z": glyph("file-zip", "#afb42b"), rar: glyph("file-zip", "#afb42b"), gz: glyph("file-zip", "#afb42b"), tar: glyph("file-zip", "#afb42b"),
  pdf: badge("PDF", "#d32f2f"), exe: glyph("gear", "#8bc34a"), dll: glyph("gear", "#8bc34a"),
  lock: glyph("lock", "#8a8a8a"), env: glyph("symbol-key", "#e5c07b"), gitignore: glyph("source-control", "#f05133"),
  blend: badge("BL", "#ea7600"), fbx: glyph("package", "#ff8a65"), obj: glyph("package", "#ff8a65"),
};

const BY_NAME: Record<string, Icon> = {
  "package.json": badge("npm", "#cb3837"), "package-lock.json": glyph("lock", "#cb3837"), "pnpm-lock.yaml": glyph("lock", "#f9ad00"), "yarn.lock": glyph("lock", "#2c8ebb"),
  "tsconfig.json": badge("TS", "#3178c6"), "jsconfig.json": badge("JS", "#f1dd35", "#1f1f1f"),
  "cargo.toml": badge("RS", "#dea584", "#1f1f1f"), "cargo.lock": glyph("lock", "#dea584"),
  ".gitignore": glyph("source-control", "#f05133"), ".gitattributes": glyph("source-control", "#f05133"), ".gitmodules": glyph("source-control", "#f05133"),
  dockerfile: glyph("vm", "#2496ed"), "docker-compose.yml": glyph("vm", "#2496ed"), "docker-compose.yaml": glyph("vm", "#2496ed"),
  "readme.md": glyph("info", "#42a5f5"), license: glyph("law", "#e5c07b"), "license.md": glyph("law", "#e5c07b"), "license.txt": glyph("law", "#e5c07b"),
  ".env": glyph("symbol-key", "#e5c07b"), ".env.local": glyph("symbol-key", "#e5c07b"), ".editorconfig": glyph("settings", "#6d8086"),
  "agents.md": glyph("sparkle", "#c586c0"), "claude.md": glyph("sparkle", "#d97757"), ".cursorrules": glyph("sparkle", "#c586c0"),
  "default.project.json": badge("RJ", "#e2231a"), "wally.toml": badge("W", "#ad3d3d"), "aftman.toml": glyph("tools", "#8a8a8a"),
  "rokit.toml": glyph("tools", "#8a8a8a"), "selene.toml": glyph("checklist", "#6c71c4"), "stylua.toml": glyph("symbol-color", "#00a2ff"),
  "main.lua": badge("LÖ", "#e74a99"), "conf.lua": badge("LÖ", "#e74a99"),
};

const FOLDER_COLORS: [RegExp, string][] = [
  [/^(src|source|app|lib)$/, "#42a5f5"],
  [/^node_modules$/, "#8bc34a"],
  [/^\.git(hub)?$/, "#f05133"],
  [/^(test|tests|__tests__|spec|specs|e2e)$/, "#26a69a"],
  [/^(assets|images|img|icons|public|static|media|res|resources|sounds|audio|fonts)$/, "#ffca28"],
  [/^(docs?|documentation)$/, "#90a4ae"],
  [/^(dist|build|out|target|bin|obj|release|debug)$/, "#8d8d8d"],
  [/^\.(vscode|cursor|claude|idea|kodu)$/, "#7e57c2"],
  [/^(components|ui|views|pages|screens)$/, "#ffa726"],
  [/^(utils?|helpers|shared|common|core)$/, "#66bb6a"],
  [/^(scripts|tools|bin)$/, "#ab47bc"],
  [/^(config|configs|settings|\.config)$/, "#78909c"],
  [/^(server|api|backend|services?)$/, "#ef5350"],
  [/^(client|frontend|web)$/, "#29b6f6"],
  [/^(packages|modules|vendor|packages?)$/, "#8d6e63"],
  [/^(replicatedstorage|serverscriptservice|starterplayer|startergui|workspace|shared)$/i, "#00a2ff"],
];

function svgBadge(text: string, color: string, fg: string) {
  const size = text.length === 1 ? 9.5 : text.length === 2 ? 7.4 : 5.6;
  return `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1" y="2.5" width="14" height="11" rx="2.5" fill="${color}"/><text x="8" y="8.4" dominant-baseline="middle" text-anchor="middle" font-size="${size}" font-weight="700" font-family="Segoe UI, Arial, sans-serif" fill="${fg}">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</text></svg>`;
}

function svgFolder(color: string, open: boolean) {
  return open
    ? `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.5 1.5h5.9a1 1 0 0 1 1 1V6H4.2a1 1 0 0 0-.95.68L1.5 12z" fill="${color}" opacity=".75"/><path d="M3.3 6.5h11.4a.6.6 0 0 1 .57.8l-1.8 5.5a1 1 0 0 1-.95.7H1.8a.4.4 0 0 1-.38-.53L3.1 7a.7.7 0 0 1 .2-.5z" fill="${color}"/></svg>`
    : `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 3.5a1 1 0 0 1 1-1h3.6l1.5 1.5h5.9a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="${color}"/><path d="M1.5 5.5h13" stroke="#000" stroke-opacity=".18"/></svg>`;
}

function lookup(name: string): Icon {
  const lower = name.toLowerCase();
  if (BY_NAME[lower]) return BY_NAME[lower];
  if (/^vite\.config\./.test(lower)) return badge("⚡", "#646cff");
  if (/\.(test|spec)\.[jt]sx?$/.test(lower)) return badge("✓", "#26a69a");
  if (/\.d\.ts$/.test(lower)) return badge("DTS", "#2b6aa8");
  if (/\.(client|server)\.luau?$/.test(lower)) return badge(lower.includes(".server.") ? "SV" : "CL", lower.includes(".server.") ? "#e2231a" : "#00a2ff");
  if (lower.startsWith(".env")) return BY_EXT.env;
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  return BY_EXT[ext] ?? glyph("file", "#9aa0a6");
}

/** Icon element for a file name. */
// Devicon v2.17.0, bundled for offline use. See language-icons/LICENSE.
const logos = import.meta.glob<string>("./language-icons/*.svg", { eager: true, query: "?url", import: "default" });
const languages: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", mts: "typescript", cts: "typescript",
  jsx: "react", tsx: "react", py: "python", java: "java", css: "css3", html: "html5", htm: "html5",
  sh: "bash", bash: "bash", cs: "csharp", ps1: "powershell", cpp: "cplusplus", cc: "cplusplus", hpp: "cplusplus",
  c: "c", rs: "rust", php: "php", go: "go", kt: "kotlin", lua: "lua", swift: "swift", rb: "ruby",
  dart: "dart", vue: "vuejs", json: "json", md: "markdown",
};

export function fileIconEl(name: string): HTMLElement {
  const icon = lookup(name);
  const el = document.createElement("span");
  el.className = "file-icon";
  const lang = name.includes(".") ? languages[name.split(".").pop()!.toLowerCase()] : undefined;
  const url = logos["./language-icons/" + lang + ".svg"];
  if (url) {
    const img = document.createElement("img");
    img.alt = "";
    img.src = url;
    if (["rust", "markdown", "json", "bash"].includes(lang!)) img.className = "mono-logo";
    el.append(img);
  } else if ("badge" in icon) el.innerHTML = svgBadge(icon.badge, icon.color, icon.text ?? "#fff");
  else {
    const i = document.createElement("i");
    i.className = `codicon codicon-${icon.glyph}`;
    i.style.color = icon.color;
    el.append(i);
  }
  return el;
}

/** Icon element for a folder name. */
export function folderIconEl(name: string, open: boolean): HTMLElement {
  const color = FOLDER_COLORS.find(([re]) => re.test(name))?.[1] ?? "#dcb67a";
  const el = document.createElement("span");
  el.className = "file-icon";
  el.innerHTML = svgFolder(color, open);
  return el;
}

let markId = 0;
/** The Kodu mark (the app icon's glyph without its tile): a stem in the text color and a gradient chevron. */
export function koduMark(cls = "kodu-mark"): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = cls;
  const id = `kodu-accent-${markId++}`;
  el.innerHTML = `<svg viewBox="128 104 264 304" width="1em" height="1em" aria-hidden="true">`
    + `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7cb7ff"/><stop offset="1" stop-color="#8f7bff"/></linearGradient></defs>`
    + `<path d="M176 152V360" stroke="currentColor" stroke-width="48" stroke-linecap="round"/>`
    + `<path d="M344 152 248 256 344 360" fill="none" stroke="url(#${id})" stroke-width="48" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return el;
}
