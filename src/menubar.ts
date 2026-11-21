// Application menu bar (File, Edit, View, ...) built on the command registry.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { h, icon } from "./ui";
import { koduMark } from "./icons";
import { bus } from "./state";
import { getCommand, runCommand } from "./palette";

/** A command id, a separator, or a custom action. */
export type MenuEntry = string | "-" | { label: string; keybinding?: string; run: () => void };

export interface Menu {
  label: string;
  items: () => MenuEntry[];
}

let openIndex = -1;
let dropdown: HTMLElement | null = null;
let barEl: HTMLElement;
let menus: Menu[] = [];

/** "File: Save All" -> "Save All" */
function shortLabel(label: string) {
  return label.replace(/^[A-Za-z]+: /, "");
}

export function initMenubar(host: HTMLElement, defs: Menu[]) {
  menus = defs;
  barEl = h("div", { class: "menubar", role: "menubar" },
    h("span", { class: "menubar-logo" }, koduMark()),
    ...defs.map((m, i) => h("div", {
      class: "menubar-item",
      role: "menuitem",
      onmousedown: (e: MouseEvent) => { e.preventDefault(); openIndex === i ? close() : open(i); },
      onmouseenter: () => { if (openIndex >= 0 && openIndex !== i) open(i); },
    }, m.label)));
  // The menu bar doubles as the window title bar: drag the empty space to move, double-click to maximize.
  barEl.setAttribute("data-tauri-drag-region", "");
  const title = h("div", { class: "titlebar-title", "data-tauri-drag-region": "" }, document.title);
  bus.on("title", (t) => { title.textContent = t as string; });
  const win = getCurrentWindow();
  const maxBtn = h("button", { class: "win-btn", title: "Maximize", onclick: () => void win.toggleMaximize() }, icon("chrome-maximize"));
  const syncMax = async () => {
    const max = await win.isMaximized();
    maxBtn.replaceChildren(icon(max ? "chrome-restore" : "chrome-maximize"));
    maxBtn.title = max ? "Restore Down" : "Maximize";
    document.documentElement.classList.toggle("maximized", max);
  };
  void win.onResized(() => void syncMax());
  void syncMax();
  barEl.append(title,
    h("div", { class: "win-controls" },
      h("button", { class: "win-btn", title: "Minimize", onclick: () => void win.minimize() }, icon("chrome-minimize")),
      maxBtn,
      h("button", { class: "win-btn close", title: "Close", onclick: () => void win.close() }, icon("chrome-close"))));
  host.append(barEl);
  window.addEventListener("mousedown", (e) => {
    if (dropdown && !dropdown.contains(e.target as Node) && !barEl.contains(e.target as Node)) close();
  }, true);
  window.addEventListener("keydown", (e) => {
    if (openIndex < 0) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      open((openIndex + (e.key === "ArrowRight" ? 1 : -1) + menus.length) % menus.length);
    }
  }, true);
  window.addEventListener("blur", close);
}

function open(i: number) {
  close();
  openIndex = i;
  const anchor = barEl.querySelectorAll<HTMLElement>(".menubar-item")[i];
  anchor.classList.add("open");
  // Keep focus where it was so Edit actions apply to the editor or input the user was in.
  dropdown = h("div", { class: "context-menu menubar-dropdown", role: "menu", onmousedown: (e: MouseEvent) => e.preventDefault() });
  for (const entry of menus[i].items()) {
    if (entry === "-") { dropdown.append(h("div", { class: "menu-sep" })); continue; }
    let label: string, key: string | undefined, run: () => void;
    if (typeof entry === "string") {
      const cmd = getCommand(entry);
      if (!cmd) continue;
      label = shortLabel(cmd.label);
      key = cmd.keybinding;
      run = () => runCommand(entry);
    } else ({ label, keybinding: key, run } = entry);
    dropdown.append(h("div", { class: "menu-item", role: "menuitem", onclick: () => { close(); run(); } },
      h("span", { class: "menu-label" }, label), key ? h("span", { class: "menu-key" }, key) : null));
  }
  document.body.append(dropdown);
  const r = anchor.getBoundingClientRect();
  dropdown.style.left = `${Math.min(r.left, window.innerWidth - dropdown.offsetWidth - 4)}px`;
  dropdown.style.top = `${r.bottom}px`;
}

function close() {
  dropdown?.remove();
  dropdown = null;
  barEl?.querySelectorAll(".menubar-item.open").forEach((el) => el.classList.remove("open"));
  openIndex = -1;
}
