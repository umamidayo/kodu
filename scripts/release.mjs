// Release helper.
//   node scripts/release.mjs 0.2.0      bump the version in every manifest (needs a "## [0.2.0]" section in CHANGELOG.md)
//   node scripts/release.mjs notes 0.2.0  print that version's CHANGELOG section (used by CI for the GitHub release body)
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const write = (p, s) => writeFileSync(join(root, p), s);

function notes(version) {
  const lines = read("CHANGELOG.md").split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "notes") {
  const n = notes(arg);
  if (!n) { console.error(`CHANGELOG.md has no "## [${arg}]" section.`); process.exit(1); }
  console.log(`${n}\n\n---\nDownload **Kodu_${arg}_x64-setup.exe** below to install. Existing installs update themselves.`);
} else if (/^\d+\.\d+\.\d+$/.test(cmd ?? "")) {
  const v = cmd;
  if (!notes(v)) { console.error(`Add a "## [${v}] - YYYY-MM-DD" section to CHANGELOG.md first.`); process.exit(1); }
  const pkg = JSON.parse(read("package.json")); pkg.version = v; write("package.json", JSON.stringify(pkg, null, 2) + "\n");
  const lock = JSON.parse(read("package-lock.json")); lock.version = v; lock.packages[""].version = v; write("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
  const conf = JSON.parse(read("src-tauri/tauri.conf.json")); conf.version = v; write("src-tauri/tauri.conf.json", JSON.stringify(conf, null, 2) + "\n");
  write("src-tauri/Cargo.toml", read("src-tauri/Cargo.toml").replace(/^version = "[^"]+"/m, `version = "${v}"`));
  write("src-tauri/Cargo.lock", read("src-tauri/Cargo.lock").replace(/(name = "kodu"\r?\nversion = )"[^"]+"/, `$1"${v}"`));
  console.log(`Version set to ${v}. Next:\n  git commit -am "Release v${v}"\n  git tag v${v}\n  git push && git push origin v${v}`);
} else {
  console.error("Usage: node scripts/release.mjs <x.y.z> | notes <x.y.z>");
  process.exit(1);
}
