// Generates the Discord Rich Presence art assets into assets/discord/: 512x512 PNG icons (Discord's minimum)
// and cover.png (1024x576, the application's Rich Presence cover image).
// Each file name is the asset key Kodu sends, so upload them as-is at
// discord.com/developers -> your application -> Rich Presence -> Art Assets.
// Logos live in assets/discord/logos/<key>.svg (devicon, MIT; toml from simple-icons, CC0;
// luau/sql/file drawn here). Keys and tints come from src/presenceIcons.json; kodu.png is src-tauri/icon.svg.
//   node scripts/discord-assets.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "assets", "discord");
const SIZE = 512;
const INSET = 104; // logo padding inside the tile

const render = (svg) => new Resvg(svg, { fitTo: { mode: "width", value: SIZE } }).render().asPng();

/** Strips the outer <svg> so the logo can be nested, keeping its viewBox. */
function inner(svg) {
  const open = svg.match(/<svg[^>]*>/)[0];
  const viewBox = open.match(/viewBox="([^"]+)"/)[1];
  return { viewBox, body: svg.slice(svg.indexOf(open) + open.length, svg.lastIndexOf("</svg>")) };
}

/** Recolors a monochrome logo (e.g. Rust and Markdown are black, invisible on a dark tile). */
function tint(body, color) {
  return `<g fill="${color}">${body.replace(/fill="(?!none)[^"]*"/g, `fill="${color}"`).replace(/fill:\s*#[0-9a-fA-F]{3,6}/g, `fill:${color}`)}</g>`;
}

// Same tile as the app icon so the large image and the small Kodu badge match.
const tile = (content) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#20242f"/><stop offset="1" stop-color="#14161c"/></linearGradient></defs>
  <rect width="${SIZE}" height="${SIZE}" rx="116" fill="url(#bg)"/>${content}</svg>`;

writeFileSync(join(out, "kodu.png"), render(readFileSync(join(root, "src-tauri", "icon.svg"), "utf8")));

const icons = JSON.parse(readFileSync(join(root, "src", "presenceIcons.json"), "utf8"));
for (const [key, icon] of Object.entries(icons)) {
  const { viewBox, body } = inner(readFileSync(join(out, "logos", `${key}.svg`), "utf8"));
  const box = SIZE - INSET * 2;
  const logo = `<svg x="${INSET}" y="${INSET}" width="${box}" height="${box}" viewBox="${viewBox}">${icon.tint ? tint(body, icon.tint) : body}</svg>`;
  writeFileSync(join(out, `${key}.png`), render(tile(logo)));
}
// ---------------- Cover image (1024x576) ----------------

/** Prefixes ids so several logos can share one SVG without their gradients colliding. */
const scope = (body, p) => body.replace(/id="([^"]+)"/g, `id="${p}$1"`).replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`).replace(/href="#([^"]+)"/g, `href="#${p}$1"`);

function cover() {
  const W = 1024, H = 576;
  const app = inner(readFileSync(join(root, "src-tauri", "icon.svg"), "utf8"));
  // A tilted wall of language tiles on the right, fading out toward the text.
  const wall = ["vue", "dart", "php", "zig", "ts", "py", "css", "swift", "rs", "js", "go", "kt", "cpp", "luau", "java", "rb", "gd", "html", "cs", "lua"];
  const T = 112, GAP = 26, COLS = 4;
  const tiles = wall.map((key, i) => {
    const { viewBox, body } = inner(readFileSync(join(out, "logos", `${key}.svg`), "utf8"));
    const icon = icons[key];
    const col = i % COLS, row = Math.floor(i / COLS);
    const x = col * (T + GAP) + (row % 2) * ((T + GAP) / 2), y = row * (T + GAP);
    const logo = scope(icon.tint ? tint(body, icon.tint) : body, `l${i}_`);
    return `<g transform="translate(${x} ${y})"><rect width="${T}" height="${T}" rx="28" fill="#1a1e28" stroke="#2a3040" stroke-width="1.5"/>
      <svg x="30" y="30" width="${T - 60}" height="${T - 60}" viewBox="${viewBox}">${logo}</svg></g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="cbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b1f2b"/><stop offset="1" stop-color="#0e1015"/></linearGradient>
    <radialGradient id="glow" cx="0.22" cy="0.42" r="0.55"><stop offset="0" stop-color="#7c8cff" stop-opacity="0.22"/><stop offset="1" stop-color="#7c8cff" stop-opacity="0"/></radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.45" stop-color="#fff" stop-opacity="0.55"/><stop offset="1" stop-color="#fff" stop-opacity="0.9"/></linearGradient>
    <mask id="wallmask"><rect x="470" width="${W - 470}" height="${H}" fill="url(#fade)"/></mask>
    <linearGradient id="word" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#c9d4ff"/></linearGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7cb7ff"/><stop offset="1" stop-color="#8f7bff"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#cbg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <g mask="url(#wallmask)"><g transform="translate(585 -95) rotate(-14)">${tiles}</g></g>
  <svg x="88" y="142" width="132" height="132" viewBox="${app.viewBox}">${scope(app.body, "app_")}</svg>
  <text x="84" y="370" font-family="Segoe UI Variable Display, Segoe UI, sans-serif" font-weight="700" font-size="96" letter-spacing="-2" fill="url(#word)">Kodu</text>
  <rect x="90" y="398" width="64" height="5" rx="2.5" fill="url(#bar)"/>
  <text x="88" y="448" font-family="Segoe UI Variable Text, Segoe UI, sans-serif" font-size="30" fill="#c3cad8">The AI-native code editor</text>
  <text x="88" y="486" font-family="Segoe UI Variable Text, Segoe UI, sans-serif" font-size="20" fill="#7d879b">Describe it. Build it. Ship it.</text>
</svg>`;
}

writeFileSync(join(out, "cover.png"), new Resvg(cover(), { fitTo: { mode: "width", value: 1024 }, font: { loadSystemFonts: true, defaultFontFamily: "Segoe UI" } }).render().asPng());
console.log(`Wrote ${Object.keys(icons).length + 1} icons and cover.png to ${out}`);
