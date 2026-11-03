// Appearance dialog: color theme picker (live preview), window transparency and backdrop effect.
import { state, updateSetting, Settings } from "./state";
import { h, icon, toast } from "./ui";
import { THEMES, Theme, applyTheme, applyWindowEffect, themePreview, currentTheme } from "./themes";

const EFFECTS: { id: Settings["window.effect"]; label: string; hint: string }[] = [
  { id: "none", label: "None", hint: "Plain see-through" },
  { id: "blur", label: "Blur", hint: "Frosted glass" },
  { id: "acrylic", label: "Acrylic", hint: "Frosted + tint (may lag when dragging on Windows 10)" },
  { id: "mica", label: "Mica", hint: "Windows 11 only" },
];

export function showAppearance() {
  const original = { theme: state.settings.theme, opacity: state.settings["window.opacity"], effect: state.settings["window.effect"] };
  let selected: Theme = currentTheme();
  let opacity = original.opacity;
  let effect = original.effect;

  const cards = THEMES.map((t) => {
    const card = h("button", {
      class: `theme-card ${t.id === selected.id ? "selected" : ""}`,
      onmouseenter: () => applyTheme(t, opacity),
      onmouseleave: () => applyTheme(selected, opacity),
      onfocus: () => applyTheme(t, opacity),
      onclick: () => select(t),
    }, themePreview(t), h("span", { class: "theme-name" }, t.name, h("span", { class: "muted small" }, t.type === "dark" ? " · dark" : " · light")));
    return { t, card };
  });

  const select = (t: Theme) => {
    selected = t;
    cards.forEach((c) => c.card.classList.toggle("selected", c.t === t));
    applyTheme(t, opacity);
  };

  const valueEl = h("span", { class: "opacity-value" }, `${Math.round(opacity * 100)}%`);
  const slider = h("input", { type: "range", min: "30", max: "100", step: "1", value: String(Math.round(opacity * 100)), class: "opacity-slider" });
  slider.addEventListener("input", () => {
    opacity = Number(slider.value) / 100;
    valueEl.textContent = `${slider.value}%`;
    applyTheme(selected, opacity);
  });

  const effectBtns = EFFECTS.map((e) => h("button", {
    class: `seg ${e.id === effect ? "on" : ""}`, title: e.hint,
    onclick: async () => {
      const err = await applyWindowEffect(e.id);
      if (err) { toast(`${e.label} isn't available here: ${err}`, "error"); return; }
      effect = e.id;
      effectBtns.forEach((b, i) => b.classList.toggle("on", EFFECTS[i].id === effect));
      if (effect !== "none" && opacity === 1) { opacity = 0.85; slider.value = "85"; valueEl.textContent = "85%"; applyTheme(selected, opacity); }
    },
  }, e.label));

  const save = async () => {
    overlay.remove();
    await updateSetting("theme", selected.id);
    await updateSetting("window.opacity", opacity);
    await updateSetting("window.effect", effect);
  };
  const cancel = async () => {
    overlay.remove();
    applyTheme(currentTheme(), original.opacity);
    if (effect !== original.effect) await applyWindowEffect(original.effect);
  };

  const box = h("div", { class: "dialog appearance" },
    h("div", { class: "appearance-head" }, icon("symbol-color"), h("span", null, "Appearance")),
    h("div", { class: "appearance-label" }, "Color theme"),
    h("div", { class: "theme-grid" }, ...cards.map((c) => c.card)),
    h("div", { class: "appearance-label" }, "Window transparency"),
    h("div", { class: "opacity-row" }, h("span", { class: "muted small" }, "See-through"), slider, h("span", { class: "muted small" }, "Solid"), valueEl),
    h("div", { class: "appearance-label" }, "Backdrop"),
    h("div", { class: "segmented" }, ...effectBtns),
    h("div", { class: "muted small" }, "Tip: Blur makes see-through text easier to read. Lower the transparency slider to see your desktop."),
    h("div", { class: "dialog-actions" }, h("button", { class: "btn", onclick: cancel }, "Cancel"), h("button", { class: "btn primary", onclick: save }, "Apply")),
  );
  // No dimming backdrop here, so theme and transparency previews show the real window.
  const overlay = h("div", { class: "overlay center clear" }, box);
  overlay.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") void cancel();
    if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") void save();
    if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key) && (e.target as HTMLElement).classList.contains("theme-card")) {
      e.preventDefault();
      const i = cards.findIndex((c) => c.card === e.target);
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? 3 : -3;
      const next = cards[Math.max(0, Math.min(cards.length - 1, i + step))];
      next.card.focus();
      select(next.t);
    }
  });
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) void cancel(); });
  document.body.append(overlay);
  cards.find((c) => c.t === selected)?.card.focus();
}
