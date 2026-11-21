// Generates the Discord Rich Presence art assets into assets/discord/ (512x512 PNGs, Discord's minimum).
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
console.log(`Wrote ${Object.keys(icons).length + 1} icons to ${out}`);
