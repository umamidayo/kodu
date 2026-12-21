// Generates the Discord Rich Presence art assets into assets/discord/: 512x512 PNG icons (Discord's minimum)
// and cover.png (1024x576, the application's Rich Presence cover image).
// Each file name is the asset key Kodu sends, so upload them as-is at
// discord.com/developers -> your application -> Rich Presence -> Art Assets.
// Logos live in assets/discord/logos/<key>.svg (devicon, MIT; toml from simple-icons, CC0;
// luau/sql/file drawn here). Keys and tints come from src/presenceIcons.json. Kodu uses the Tauri icon.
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

// Language badges keep their original dark tiles.
const tile = (content) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${SIZE} ${SIZE}">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#20242f"/><stop offset="1" stop-color="#14161c"/></linearGradient></defs>
  <rect width="${SIZE}" height="${SIZE}" rx="116" fill="url(#bg)"/>${content}</svg>`;

const ghost = readFileSync(join(root, "src-tauri", "icons", "icon.png"));
writeFileSync(join(out, "kodu.png"), ghost);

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

function cover(wide = false) {
  const banner = readFileSync(join(out, "artwork", "banner.png")).toString("base64");
  // Stagger the rows, leaving the middle open for the mascot and lettering.
  // Use each badge once, with the same colors and silhouettes as the file icons.
  const keys = wide ? ["ts", "py", "cpp", "rs", "js", "lua", "go", "html", "jsx", "css", "cs", "vue"] : Object.keys(icons);
  const rows = wide ? [4, 4, 4] : [8, 7, 2, 2, 7, 8];
  if (keys.length !== rows.reduce((a, b) => a + b)) throw new Error("Update the Discord cover layout for the new icon count");
  let i = 0;
  const pattern = rows.map((count, row) => Array.from({ length: count }, (_, col) => {
    const n = i++;
    const key = keys[(n * 13) % keys.length];
    const { viewBox, body } = inner(readFileSync(join(out, "logos", key + ".svg"), "utf8"));
    const source = icons[key].tint ? tint(body, icons[key].tint) : body;
    const inset = row === 2 ? 74 : 128;
    const x = wide ? [48, 158, 866, 976][col] + (row === 1 ? 13 : -5)
      : count === 2 ? (col ? 1024 - inset : inset) : 512 + (col - (count - 1) / 2) * 128;
    const y = 48 + row * 96 + [0, 6, -7, 3, -4][n % 5];
    const angle = [-12, 8, -5, 13, -9, 4, 10][n % 7];
    const size = [46, 40, 48, 43, 50][n % 5];
    return `<g transform="translate(${x},${y}) rotate(${angle})">
      <svg x="${-size/2}" y="${-size/2}" width="${size}" height="${size}" viewBox="${viewBox}">${scope(source, "badge" + n + "_")}</svg>
    </g>`;
  }).join("")).join("");
  const height = wide ? 288 : 576;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1024" height="${height}">
    <defs><filter id="soft"><feColorMatrix type="saturate" values="0.45"/></filter></defs>
    <image width="1024" height="${height}" preserveAspectRatio="xMidYMid slice" xlink:href="data:image/png;base64,${banner}"/>
    <g opacity="0.15" filter="url(#soft)">${pattern}</g>
  </svg>`;
}

writeFileSync(join(out, "cover.png"), new Resvg(cover()).render().asPng());
writeFileSync(join(root, "assets", "github-banner.png"), new Resvg(cover(true)).render().asPng());
console.log(`Wrote ${Object.keys(icons).length + 1} icons and cover.png to ${out}`);
