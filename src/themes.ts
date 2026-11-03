// Color themes (UI + Monaco syntax + terminal) and window transparency.
import { invoke } from "@tauri-apps/api/core";
import { monaco } from "./editor";
import { state, bus } from "./state";

interface Palette {
  red: string; orange: string; yellow: string; green: string; cyan: string; blue: string; purple: string; comment: string;
}

interface Syntax {
  keyword: string; control: string; string: string; number: string; type: string; function: string;
  variable: string; constant: string; comment: string; tag: string; attribute: string; regexp: string; operator: string;
}

export interface Theme {
  id: string;
  name: string;
  type: "dark" | "light";
  editor: string; // editor background
  side: string; // sidebars, tabs, status bar
  fg: string;
  accent: string;
  palette: Palette;
  syntax?: Partial<Syntax>;
}

const pal = (red: string, orange: string, yellow: string, green: string, cyan: string, blue: string, purple: string, comment: string): Palette =>
  ({ red, orange, yellow, green, cyan, blue, purple, comment });

export const THEMES: Theme[] = [
  { id: "kodu-dark", name: "Kodu Dark", type: "dark", editor: "#1e1e1e", side: "#181818", fg: "#cccccc", accent: "#0078d4",
    palette: pal("#f14c4c", "#ce9178", "#dcdcaa", "#6a9955", "#4ec9b0", "#569cd6", "#c586c0", "#6a9955"),
    syntax: { keyword: "#569cd6", control: "#c586c0", string: "#ce9178", number: "#b5cea8", type: "#4ec9b0", function: "#dcdcaa", variable: "#9cdcfe", constant: "#4fc1ff", tag: "#569cd6", attribute: "#9cdcfe", regexp: "#d16969", operator: "#d4d4d4" } },
  { id: "kodu-midnight", name: "Kodu Midnight", type: "dark", editor: "#0f111a", side: "#0b0d14", fg: "#c8d3f5", accent: "#6e9eff",
    palette: pal("#ff6b8b", "#ffa166", "#ffd479", "#8fe388", "#5ce1e6", "#6e9eff", "#c792ea", "#5b6488") },
  { id: "one-dark", name: "One Dark", type: "dark", editor: "#282c34", side: "#21252b", fg: "#abb2bf", accent: "#528bff",
    palette: pal("#e06c75", "#d19a66", "#e5c07b", "#98c379", "#56b6c2", "#61afef", "#c678dd", "#5c6370") },
  { id: "dracula", name: "Dracula", type: "dark", editor: "#282a36", side: "#21222c", fg: "#f8f8f2", accent: "#bd93f9",
    palette: pal("#ff5555", "#ffb86c", "#f1fa8c", "#50fa7b", "#8be9fd", "#8be9fd", "#bd93f9", "#6272a4"),
    syntax: { keyword: "#ff79c6", control: "#ff79c6", function: "#50fa7b", type: "#8be9fd", string: "#f1fa8c", tag: "#ff79c6", attribute: "#50fa7b" } },
  { id: "monokai", name: "Monokai", type: "dark", editor: "#272822", side: "#1e1f1c", fg: "#f8f8f2", accent: "#66d9ef",
    palette: pal("#f92672", "#fd971f", "#e6db74", "#a6e22e", "#66d9ef", "#66d9ef", "#ae81ff", "#75715e"),
    syntax: { keyword: "#f92672", control: "#f92672", string: "#e6db74", function: "#a6e22e", type: "#66d9ef", number: "#ae81ff", constant: "#ae81ff", tag: "#f92672", attribute: "#a6e22e" } },
  { id: "nord", name: "Nord", type: "dark", editor: "#2e3440", side: "#272c36", fg: "#d8dee9", accent: "#88c0d0",
    palette: pal("#bf616a", "#d08770", "#ebcb8b", "#a3be8c", "#8fbcbb", "#81a1c1", "#b48ead", "#616e88"),
    syntax: { keyword: "#81a1c1", control: "#81a1c1", function: "#88c0d0", type: "#8fbcbb", number: "#b48ead", variable: "#d8dee9" } },
  { id: "tokyo-night", name: "Tokyo Night", type: "dark", editor: "#1a1b26", side: "#16161e", fg: "#a9b1d6", accent: "#7aa2f7",
    palette: pal("#f7768e", "#ff9e64", "#e0af68", "#9ece6a", "#7dcfff", "#7aa2f7", "#bb9af7", "#565f89") },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", type: "dark", editor: "#1e1e2e", side: "#181825", fg: "#cdd6f4", accent: "#cba6f7",
    palette: pal("#f38ba8", "#fab387", "#f9e2af", "#a6e3a1", "#94e2d5", "#89b4fa", "#cba6f7", "#6c7086") },
  { id: "gruvbox-dark", name: "Gruvbox Dark", type: "dark", editor: "#282828", side: "#1d2021", fg: "#ebdbb2", accent: "#458588",
    palette: pal("#fb4934", "#fe8019", "#fabd2f", "#b8bb26", "#8ec07c", "#83a598", "#d3869b", "#928374"),
    syntax: { keyword: "#fb4934", control: "#fb4934", function: "#b8bb26", type: "#fabd2f", string: "#b8bb26", number: "#d3869b", variable: "#83a598" } },
  { id: "kodu-light", name: "Kodu Light", type: "light", editor: "#ffffff", side: "#f8f8f8", fg: "#3b3b3b", accent: "#005fb8",
    palette: pal("#cd3131", "#a31515", "#795e26", "#008000", "#267f99", "#0000ff", "#af00db", "#008000"),
    syntax: { keyword: "#0000ff", control: "#af00db", string: "#a31515", number: "#098658", type: "#267f99", function: "#795e26", variable: "#001080", constant: "#0070c1", tag: "#800000", attribute: "#e50000", regexp: "#811f3f", operator: "#000000" } },
  { id: "solarized-light", name: "Solarized Light", type: "light", editor: "#fdf6e3", side: "#eee8d5", fg: "#586e75", accent: "#268bd2",
    palette: pal("#dc322f", "#cb4b16", "#b58900", "#859900", "#2aa198", "#268bd2", "#6c71c4", "#93a1a1"),
    syntax: { keyword: "#859900", control: "#859900", string: "#2aa198", type: "#b58900", function: "#268bd2", number: "#d33682" } },
];

// ---------------- Color helpers ----------------

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hex([r, g, b]: number[]): string {
  return "#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
}

function mix(a: string, b: string, t: number): string {
  const x = rgb(a), y = rgb(b);
  return hex(x.map((v, i) => v + (y[i] - v) * t));
}

function rgba(c: string, alpha: number): string {
  const [r, g, b] = rgb(c);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** #rrggbbaa, which Monaco understands. */
function hexA(c: string, alpha: number): string {
  return hex(rgb(c)) + Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, "0");
}

function luminance(c: string) {
  const [r, g, b] = rgb(c).map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function syntaxOf(t: Theme): Syntax {
  const p = t.palette;
  return {
    keyword: p.purple, control: p.purple, string: p.green, number: p.orange, type: p.yellow, function: p.blue,
    variable: t.fg, constant: p.orange, comment: p.comment, tag: p.red, attribute: p.orange, regexp: p.cyan, operator: p.cyan,
    ...t.syntax,
  };
}

// ---------------- Applying ----------------

export function themeById(id: string): Theme {
  const legacy = id === "dark" ? "kodu-dark" : id === "light" ? "kodu-light" : id;
  return THEMES.find((t) => t.id === legacy) ?? THEMES[0];
}

export function currentTheme(): Theme {
  return themeById(state.settings.theme);
}

/** Applies a theme and window opacity. `preview` skips nothing; it just lets the picker try themes live. */
export function applyTheme(theme: Theme = currentTheme(), opacity = state.settings["window.opacity"]) {
  const op = Math.max(0.3, Math.min(1, opacity));
  const dark = theme.type === "dark";
  const p = theme.palette;
  const elev = dark ? mix(theme.editor, "#ffffff", 0.05) : "#ffffff";
  const inputBg = dark ? mix(theme.editor, "#ffffff", 0.07) : "#ffffff";
  const border = mix(theme.side, theme.fg, dark ? 0.1 : 0.12);
  const accentFg = luminance(theme.accent) > 0.6 ? "#1a1a1a" : "#ffffff";
  const surfaceAlpha = Math.min(1, op + 0.2);

  const vars: Record<string, string> = {
    "--bg": rgba(theme.side, op),
    "--bg-editor": rgba(theme.editor, op),
    "--bg-side": rgba(theme.side, op),
    "--bg-elev": rgba(elev, surfaceAlpha),
    "--bg-input": rgba(inputBg, surfaceAlpha),
    "--bg-popup": elev,
    "--bg-hover": rgba(theme.fg, dark ? 0.08 : 0.07),
    "--bg-active": rgba(theme.fg, dark ? 0.14 : 0.11),
    "--bg-select": rgba(theme.accent, dark ? 0.35 : 0.22),
    "--border": rgba(border, Math.min(1, op + 0.3)),
    "--fg": theme.fg,
    "--fg-strong": mix(theme.fg, dark ? "#ffffff" : "#000000", 0.35),
    "--muted": mix(theme.fg, theme.editor, 0.38),
    "--accent": theme.accent,
    "--accent-hover": mix(theme.accent, dark ? "#000000" : "#ffffff", 0.12),
    "--accent-fg": accentFg,
    "--focus": theme.accent,
    "--error": p.red,
    "--warn": p.yellow,
    "--ok": p.green,
    "--git-m": p.yellow,
    "--git-a": p.green,
    "--git-d": p.red,
    "--git-u": p.green,
    "--git-c": p.red,
    "--add": p.green,
    "--del": p.red,
  };
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.dataset.theme = theme.type;
  root.classList.toggle("see-through", op < 1);
  root.classList.add("themed");

  const s = syntaxOf(theme);
  const c = (x: string) => x.replace("#", "");
  monaco.editor.defineTheme("kodu", {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      { token: "", foreground: c(theme.fg) },
      { token: "comment", foreground: c(s.comment), fontStyle: "italic" },
      { token: "keyword", foreground: c(s.keyword) },
      { token: "keyword.flow", foreground: c(s.control) },
      { token: "keyword.control", foreground: c(s.control) },
      { token: "string", foreground: c(s.string) },
      { token: "string.escape", foreground: c(s.regexp) },
      { token: "number", foreground: c(s.number) },
      { token: "constant", foreground: c(s.constant) },
      { token: "type", foreground: c(s.type) },
      { token: "type.identifier", foreground: c(s.type) },
      { token: "identifier", foreground: c(s.variable) },
      { token: "variable", foreground: c(s.variable) },
      { token: "variable.predefined", foreground: c(s.constant) },
      { token: "predefined", foreground: c(s.function) },
      { token: "function", foreground: c(s.function) },
      { token: "regexp", foreground: c(s.regexp) },
      { token: "operator", foreground: c(s.operator) },
      { token: "delimiter", foreground: c(mix(theme.fg, theme.editor, 0.15)) },
      { token: "tag", foreground: c(s.tag) },
      { token: "metatag", foreground: c(s.tag) },
      { token: "attribute.name", foreground: c(s.attribute) },
      { token: "attribute.value", foreground: c(s.string) },
      { token: "string.key.json", foreground: c(s.function) },
      { token: "string.value.json", foreground: c(s.string) },
      { token: "annotation", foreground: c(s.constant) },
    ],
    colors: {
      // The editor is transparent; the container behind it supplies the (possibly see-through) background.
      "editor.background": "#00000000",
      "editorGutter.background": "#00000000",
      // The minimap is drawn over long lines, so it needs a background of its own.
      "minimap.background": hexA(theme.editor, 1),
      "editorStickyScroll.background": hexA(theme.editor, Math.max(op, 0.94)),
      "editorStickyScrollHover.background": hexA(mix(theme.editor, theme.fg, 0.08), 1),
      "editor.foreground": theme.fg,
      "editorLineNumber.foreground": mix(theme.fg, theme.editor, 0.6),
      "editorLineNumber.activeForeground": mix(theme.fg, dark ? "#ffffff" : "#000000", 0.2),
      "editorCursor.foreground": theme.accent,
      "editor.selectionBackground": hexA(theme.accent, dark ? 0.35 : 0.25),
      "editor.inactiveSelectionBackground": hexA(theme.accent, 0.15),
      "editor.lineHighlightBackground": hexA(theme.fg, 0.05),
      "editor.lineHighlightBorder": "#00000000",
      "editorIndentGuide.background1": hexA(theme.fg, 0.1),
      "editorIndentGuide.activeBackground1": hexA(theme.fg, 0.25),
      "editorWhitespace.foreground": hexA(theme.fg, 0.2),
      "editorWidget.background": elev,
      "editorWidget.border": border,
      "editorSuggestWidget.background": elev,
      "editorSuggestWidget.border": border,
      "editorSuggestWidget.selectedBackground": hexA(theme.accent, 0.3),
      "editorHoverWidget.background": elev,
      "editorHoverWidget.border": border,
      "editorGhostText.foreground": hexA(theme.fg, 0.45),
      "scrollbarSlider.background": hexA(theme.fg, 0.15),
      "scrollbarSlider.hoverBackground": hexA(theme.fg, 0.25),
      "scrollbarSlider.activeBackground": hexA(theme.fg, 0.35),
      "diffEditor.insertedTextBackground": hexA(p.green, 0.18),
      "diffEditor.removedTextBackground": hexA(p.red, 0.18),
      "diffEditor.insertedLineBackground": hexA(p.green, 0.1),
      "diffEditor.removedLineBackground": hexA(p.red, 0.1),
      "focusBorder": theme.accent,
    },
  });
  monaco.editor.setTheme("kodu");
  bus.emit("theme");
}

/** xterm.js colors for the current theme (background stays transparent; the panel supplies it). */
export function terminalTheme() {
  const t = currentTheme();
  const p = t.palette;
  return {
    background: "#00000000",
    foreground: t.fg,
    cursor: t.accent,
    selectionBackground: rgba(t.accent, 0.35),
    black: t.type === "dark" ? mix(t.editor, "#000000", 0.3) : "#3b3b3b",
    red: p.red, green: p.green, yellow: p.yellow, blue: p.blue, magenta: p.purple, cyan: p.cyan,
    white: t.type === "dark" ? t.fg : mix(t.fg, "#ffffff", 0.5),
    brightBlack: p.comment, brightRed: p.red, brightGreen: p.green, brightYellow: p.yellow, brightBlue: p.blue,
    brightMagenta: p.purple, brightCyan: p.cyan, brightWhite: t.type === "dark" ? "#ffffff" : t.fg,
  };
}

export async function applyWindowEffect(effect = state.settings["window.effect"]): Promise<string | null> {
  try {
    await invoke("set_window_effect", { effect });
    return null;
  } catch (err) {
    return String(err);
  }
}

/** Small swatch preview used by the theme picker. */
export function themePreview(t: Theme): HTMLElement {
  const s = syntaxOf(t);
  const el = document.createElement("div");
  el.className = "theme-preview";
  el.style.background = t.editor;
  el.innerHTML = `<div class="tp-side" style="background:${t.side}"></div><div class="tp-code">
    <div><span style="color:${s.keyword}">const</span> <span style="color:${s.variable}">hi</span> <span style="color:${t.fg}">=</span> <span style="color:${s.string}">"kodu"</span></div>
    <div><span style="color:${s.control}">if</span> <span style="color:${t.fg}">(</span><span style="color:${s.function}">ok</span><span style="color:${t.fg}">(</span><span style="color:${s.number}">42</span><span style="color:${t.fg}">))</span></div>
    <div><span style="color:${s.comment}">// ${t.name}</span></div></div>
    <div class="tp-accent" style="background:${t.accent}"></div>`;
  return el;
}
