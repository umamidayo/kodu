// Model browser: compare price, speed, context and capabilities, check access, pick per use, star favorites.
import { invoke } from "@tauri-apps/api/core";
import { state, store, updateSetting, Settings } from "./state";
import { h, icon, iconButton, clear, toast, fuzzyScore } from "./ui";
import { isClaudeModel, claudeModelName, CLAUDE_MODELS } from "./claudeCode";
import { backend, cliIds, defaultModel, modelLabel, providerName, features } from "./providers";
import { pick } from "./palette";
import { loadModels, allModelInfos, modelInfo, modelStats, modelAccess, checkAccess, ModelInfo, Access, formatCost } from "./ai";

export type ModelTarget = "agent" | "plan" | "ask" | "autocomplete" | "edit" | "index";

const TARGETS: { id: ModelTarget; label: string; hint: string }[] = [
  { id: "agent", label: "Agent", hint: "Chat in Agent mode and building plans" },
  { id: "plan", label: "Plan", hint: "Drafting plans" },
  { id: "ask", label: "Ask", hint: "Questions about your code" },
  { id: "autocomplete", label: "Autocomplete", hint: "Gray inline suggestions while you type" },
  { id: "edit", label: "Inline edit", hint: "Ctrl+K edits" },
  { id: "index", label: "Index", hint: "Codebase embeddings for semantic search" },
];

const SETTING: Record<ModelTarget, keyof Settings> = {
  agent: "ai.chatModel",
  plan: "ai.planModel",
  ask: "ai.askModel",
  autocomplete: "ai.autocompleteModel",
  edit: "ai.editModel",
  index: "ai.indexModel",
};

/** The model used for a target (Plan/Ask fall back to the Agent model). */
export function modelFor(t: ModelTarget): string {
  const v = state.settings[SETTING[t]] as string;
  return v || state.settings["ai.chatModel"];
}

export async function setModelFor(t: ModelTarget, id: string) {
  await updateSetting(SETTING[t], id as never);
}

export function isFavorite(id: string) {
  return state.settings["ai.models"].includes(id);
}

export async function toggleFavorite(id: string) {
  const favs = state.settings["ai.models"];
  await updateSetting("ai.models", favs.includes(id) ? favs.filter((m) => m !== id) : [...favs, id]);
}

export function shortName(id: string) {
  if (id === "codex-cli/default" || id === "gemini-cli/default" || id === "claude-code/default")
    return providerName(backend(id)) + " · Auto";
  if (CLAUDE_MODELS.some(model => model.id === id)) return claudeModelName(id) + " (auto)";
  if (id.startsWith("claude-code/claude-")) return id.slice("claude-code/".length);
  if (isClaudeModel(id)) return claudeModelName(id);
  if (backend(id) !== "gateway") return modelLabel(id);
  return "Vercel · " + (modelInfo(id)?.name ?? id.split("/").pop() ?? id);
}

const recentVersions = () => store.get<string[]>("chat:versions", []);
const validVersion = (value: string) => /^[a-z0-9][a-z0-9._:/+@\[\]-]{0,159}$/i.test(value);

const autoClaude = (id: string) => /^claude-code\/(default|opus|sonnet|haiku)$/.test(id);
export function lastClaudeVersion(id: string) {
  if (!autoClaude(id)) return;
  const last = store.get<{ path: string; version: string } | null>("chat:reported:" + id, null);
  if (last?.path === (state.settings["claudeCode.path"] ?? "") && validVersion(last.version)) return last.version;
}

/** A typed or saved ID is a choice. Only a provider reply can resolve an automatic selection. */
export function rememberVersion(id: string, version: string) {
  if (autoClaude(id) && validVersion(version) && version.startsWith("claude-"))
    store.set("chat:reported:" + id, { path: state.settings["claudeCode.path"] ?? "", version });
  saveVersion(id, version);
}

function saveVersion(id: string, version: string) {
  if (!validVersion(version) || backend(id) === "gateway") return;
  const full = id.slice(0, id.indexOf("/") + 1) + version;
  const recent = recentVersions();
  if (recent[0] !== full) store.set("chat:versions", [full, ...recent.filter(m => m !== full)].slice(0, 16));
}

/** Keep version selection on the same route. Never infer a CLI ID from a Gateway name. */
export async function chooseVersion(target: ModelTarget) {
  const current = modelFor(target);
  const route = backend(current);
  const prefix = current.slice(0, current.indexOf("/") + 1);
  const known = new Map<string, string>();
  for (const id of [current, ...chatModels()]) {
    if (!id.startsWith(prefix)) continue;
    const version = id.slice(prefix.length);
    if (validVersion(version)) known.set(version, id === current ? "Selected" : "Saved");
  }
  if (route === "codex") {
    const catalog = await invoke<string[]>("codex_models", { custom: state.settings["codex.path"] }).catch(() => []);
    for (const id of catalog) if (validVersion(id) && !known.has(id)) known.set(id, "CLI catalog · access varies");
    if (modelFor(target) !== current) return;
  }
  const choice = await pick(query => {
    const raw = query.trim();
    const typed = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    const matches = [...known].filter(([id]) => id.toLowerCase().includes(typed.toLowerCase()))
      .map(([id, description]) => ({ label: id, description, icon: "hubot" }));
    if (validVersion(typed) && !known.has(typed))
      matches.unshift({ label: typed, description: "Use this exact model ID", icon: "add" });
    if (known.has(typed)) matches.sort((a, b) => Number(b.label === typed) - Number(a.label === typed));
    return matches;
  }, { placeholder: providerName(route) + " · Search or enter an exact model ID" });
  if (!choice) return;
  await setModelFor(target, prefix + choice.label);
  saveVersion(current, choice.label);
}

export function chatModels() {
  const saved = features.filter(([key]) => key !== "ai.indexModel" && key !== "ai.titleModel")
    .map(([key]) => state.settings[key]).filter(Boolean);
  return [...new Set([...cliIds.map(p => defaultModel(p)), ...CLAUDE_MODELS.map(m => m.id),
    ...saved, ...recentVersions(), defaultModel("ollama"), ...state.settings["ai.models"]])]
    .filter(m => (state.settings["ai.gatewayEnabled"] || backend(m) !== "gateway") &&
      (!state.settings["ai.planOnly"] || backend(m) !== "gemini"));
}

// Typical token usage per request, used for "cost per use" estimates.
const WORKLOAD: Record<ModelTarget, { input: number; cached: number; output: number; label: string }> = {
  agent: { input: 6000, cached: 10000, output: 700, label: "per agent step" },
  plan: { input: 6000, cached: 10000, output: 1500, label: "per plan step" },
  ask: { input: 6000, cached: 6000, output: 600, label: "per answer step" },
  autocomplete: { input: 2500, cached: 0, output: 40, label: "per suggestion" },
  edit: { input: 4000, cached: 0, output: 400, label: "per edit" },
  index: { input: 1200, cached: 0, output: 0, label: "per indexed file (≈3 chunks)" },
};

export function estimateCost(m: ModelInfo, t: ModelTarget) {
  const w = WORKLOAD[t];
  return w.input * m.input + w.cached * (m.cacheRead ?? m.input) + w.output * m.output;
}

function tier(cost: number, t: ModelTarget): { cls: string; label: string } {
  const scale = t === "autocomplete" ? 0.1 : 1;
  if (cost <= 0.002 * scale) return { cls: "budget", label: "Budget" };
  if (cost <= 0.02 * scale) return { cls: "standard", label: "Standard" };
  return { cls: "premium", label: "Premium" };
}

const perM = (v: number) => (v * 1e6 >= 10 ? `$${(v * 1e6).toFixed(0)}` : `$${(v * 1e6).toFixed(2)}`);
const ctx = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n ? `${Math.round(n / 1000)}K` : "?");
const date = (s?: number) => (s ? new Date(s * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short" }) : "");

const TAG_LABELS: Record<string, [string, string]> = {
  "tool-use": ["tools", "Can use tools: required for Agent mode"],
  reasoning: ["reasoning", "Thinks before answering: better at hard problems, slower"],
  vision: ["vision", "Understands images"],
  "open-weights": ["open", "Open-weights model"],
  fast: ["fast", "Has a fast (priority) variant"],
  "web-search": ["web", "Can search the web"],
};

function accessBadge(a: Access | undefined) {
  if (a === "ok") return h("span", { class: "acc ok", title: "Works with your account" }, icon("pass-filled"), " Available");
  if (a === "restricted") return h("span", { class: "acc restricted", title: "Your Vercel account needs paid credits for this model" }, icon("lock"), " Needs credits");
  if (a === "unavailable") return h("span", { class: "acc restricted", title: "Not available right now" }, icon("circle-slash"), " Unavailable");
  return h("span", { class: "acc unknown", title: "Not checked yet" }, icon("question"), " Unchecked");
}

export async function showModelPicker(initial: ModelTarget = "agent", onChange?: () => void) {
  if (["agent", "ask", "plan"].includes(initial)) {
    const items = chatModels().map(id => ({ id, label: shortName(id), icon: "hubot" }));
    if (state.settings["ai.gatewayEnabled"]) items.push({ id: "__gateway", label: "Browse Vercel Gateway models…", icon: "cloud" });
    const chosen = await pick(items, { placeholder: "Choose a provider and model for " + initial });
    if (!chosen) return;
    if (chosen.id !== "__gateway") {
      await setModelFor(initial, chosen.id);
      onChange?.();
      return;
    }
  }
  if (!state.settings["ai.gatewayEnabled"]) return toast("Vercel Gateway is off. Choose a provider in Settings → AI.");
  let target = initial;
  let query = "";
  let sort: "recommended" | "cheapest" | "newest" | "context" | "fastest" = "recommended";
  const filters = new Set<string>(["autocomplete", "edit", "index"].includes(target) ? [] : ["tool-use"]);
  let provider = "";
  // Range filters (0 = any).
  let maxCost = 0; // USD per use for the current target
  let maxInput = 0; // USD per 1M input tokens
  let minContext = 0;
  let minOutput = 0;
  let releasedDays = 0;
  let selected: string = modelFor(target);

  const listEl = h("div", { class: "mp-list" });
  const detailEl = h("div", { class: "mp-detail" });
  const targetsEl = h("div", { class: "segmented mp-targets" });
  const filtersEl = h("div", { class: "mp-filters" });
  const rangesEl = h("div", { class: "mp-ranges" });
  const countEl = h("span", { class: "muted small" });
  const search = h("input", { class: "field mp-search", placeholder: "Search models (name, provider, id)…", spellcheck: false });
  const providerSel = h("select", { class: "select" });
  const sortSel = h("select", { class: "select" },
    ...([["recommended", "Recommended"], ["cheapest", "Cheapest"], ["fastest", "Fastest (your usage)"], ["newest", "Newest"], ["context", "Largest context"]] as const)
      .map(([v, l]) => h("option", { value: v }, l)));

  const box = h("div", { class: "dialog model-picker" },
    h("div", { class: "mp-head" }, icon("hubot"), h("span", { class: "mp-title" }, "Models"), h("span", { class: "spacer" }), iconButton("close", "Close (Esc)", () => close())),
    targetsEl,
    h("div", { class: "mp-toolbar" }, search, providerSel, sortSel),
    filtersEl,
    rangesEl,
    h("div", { class: "mp-body" }, h("div", { class: "mp-list-wrap" }, h("div", { class: "mp-list-head" }, countEl), listEl), detailEl),
    h("div", { class: "mp-foot muted small" }, "Prices are per 1M tokens (input / output). Estimates assume typical Kodu usage. Speed is measured from your own requests."),
  );
  const overlay = h("div", { class: "overlay center" }, box);
  const close = () => { overlay.remove(); onChange?.(); };
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
  overlay.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const ids = visible().map((m) => m.id);
      const i = ids.indexOf(selected);
      selected = ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))] ?? selected;
      renderList();
      renderDetail();
      listEl.querySelector(".mp-row.selected")?.scrollIntoView({ block: "nearest" });
    }
    if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") void use(selected, target);
  });
  search.addEventListener("input", () => { query = search.value; renderList(); });
  providerSel.addEventListener("change", () => { provider = providerSel.value; renderList(); });
  sortSel.addEventListener("change", () => { sort = sortSel.value as typeof sort; renderList(); });
  document.body.append(overlay);
  search.focus();

  listEl.append(h("div", { class: "empty-view" }, icon("loading", "codicon-modifier-spin"), " Loading models…"));
  await loadModels();
  const models = allModelInfos();
  if (!models.length) {
    clear(listEl);
    listEl.append(h("div", { class: "empty-view" }, "Couldn't load the model list. Check your internet connection and API key (AI: Set API Key)."));
    return;
  }
  const providers = [...new Set(models.map((m) => m.provider))].sort();
  providerSel.append(h("option", { value: "" }, "All providers"), ...providers.map((p) => h("option", { value: p }, p)));

  const favs = () => state.settings["ai.models"];

  function visible(): ModelInfo[] {
    let list = models.filter((m) => {
      if (provider && m.provider !== provider) return false;
      if (maxCost && estimateCost(m, target) > maxCost) return false;
      if (maxInput && m.input * 1e6 > maxInput) return false;
      if (minContext && m.context < minContext) return false;
      if (minOutput && m.maxOutput < minOutput) return false;
      if (releasedDays && (!m.released || m.released * 1000 < Date.now() - releasedDays * 86400_000)) return false;
      for (const f of filters) {
        if (f === "favorites" && !favs().includes(m.id)) return false;
        if (f === "usable" && (modelAccess(m.id) === "restricted" || modelAccess(m.id) === "unavailable")) return false;
        if (f !== "favorites" && f !== "usable" && !m.tags.includes(f)) return false;
      }
      return true;
    });
    if (query) {
      list = list.map((m) => ({ m, s: fuzzyScore(query, `${m.name} ${m.id}`) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.m);
      return list;
    }
    const cost = (m: ModelInfo) => estimateCost(m, target);
    const speed = (m: ModelInfo) => modelStats(m.id)?.tps ?? 0;
    list.sort((a, b) => {
      switch (sort) {
        case "cheapest": return cost(a) - cost(b);
        case "fastest": return speed(b) - speed(a) || cost(a) - cost(b);
        case "newest": return (b.released ?? 0) - (a.released ?? 0);
        case "context": return b.context - a.context;
        default: {
          const fa = favs().includes(a.id) ? 1 : 0, fb = favs().includes(b.id) ? 1 : 0;
          if (fa !== fb) return fb - fa;
          const ra = modelAccess(a.id) === "restricted" ? 1 : 0, rb = modelAccess(b.id) === "restricted" ? 1 : 0;
          if (ra !== rb) return ra - rb;
          return (b.released ?? 0) - (a.released ?? 0);
        }
      }
    });
    return list;
  }

  function renderTargets() {
    clear(targetsEl);
    for (const t of TARGETS) {
      targetsEl.append(h("button", { class: `seg ${t.id === target ? "on" : ""}`, title: t.hint, onclick: () => {
        target = t.id;
        selected = modelFor(target);
        filters.delete("tool-use");
        if (target !== "autocomplete" && target !== "edit") filters.add("tool-use");
        maxCost = 0; // cost thresholds depend on what the model is for
        renderAll();
      } }, h("span", null, t.label), h("span", { class: "seg-sub" }, shortName(modelFor(t.id)))));
    }
  }

  function renderFilters() {
    clear(filtersEl);
    const chip = (id: string, label: string, ic: string, title: string) =>
      h("button", { class: `chip-toggle ${filters.has(id) ? "on" : ""}`, title, onclick: () => { filters.has(id) ? filters.delete(id) : filters.add(id); renderFilters(); renderList(); } }, icon(ic), ` ${label}`);
    filtersEl.append(
      chip("favorites", "Favorites", "star-full", "Only your starred models"),
      chip("usable", "Usable now", "pass", "Hide models your account can't use (based on checks so far)"),
      chip("tool-use", "Tool use", "tools", "Required for Agent/Plan/Ask"),
      chip("reasoning", "Reasoning", "lightbulb", "Thinks step by step: better on hard tasks, slower and pricier"),
      chip("vision", "Vision", "eye", "Understands images"),
      chip("open-weights", "Open weights", "unlock", "Open models (often cheaper)"),
    );
  }

  function renderRanges() {
    clear(rangesEl);
    const scale = target === "autocomplete" ? 0.1 : 1;
    const range = (label: string, title: string, value: number, options: [number, string][], set: (v: number) => void) => {
      const sel = h("select", { class: `select ${value ? "active" : ""}`, title }, ...options.map(([v, l]) => h("option", { value: String(v), selected: v === value }, l)));
      sel.addEventListener("change", () => { set(Number(sel.value)); renderRanges(); renderList(); });
      return h("label", { class: "mp-range" }, h("span", { class: "muted small" }, label), sel);
    };
    const any = (l = "Any"): [number, string] => [0, l];
    rangesEl.append(
      range("Cost / use", `Estimated cost ${WORKLOAD[target].label} (typical Kodu usage)`, maxCost,
        [any(), ...[0.0005, 0.002, 0.01, 0.03, 0.1].map((v): [number, string] => [v * scale, `≤ ${formatCost(v * scale)}`])], (v) => { maxCost = v; }),
      range("Input price", "Price per 1M input tokens", maxInput,
        [any(), [0.25, "≤ $0.25 / 1M"], [1, "≤ $1 / 1M"], [3, "≤ $3 / 1M"], [10, "≤ $10 / 1M"]], (v) => { maxInput = v; }),
      range("Context", "Minimum context window (how much code/chat the model can see at once)", minContext,
        [any(), [32_000, "32K+"], [128_000, "128K+"], [200_000, "200K+"], [400_000, "400K+"], [1_000_000, "1M+"]], (v) => { minContext = v; }),
      range("Max output", "Minimum length of a single response", minOutput,
        [any(), [8_000, "8K+"], [32_000, "32K+"], [64_000, "64K+"], [128_000, "128K+"]], (v) => { minOutput = v; }),
      range("Released", "Only models released recently", releasedDays,
        [any("Any time"), [90, "Last 3 months"], [180, "Last 6 months"], [365, "Last year"], [730, "Last 2 years"]], (v) => { releasedDays = v; }),
      h("button", { class: "btn small", title: "Clear all filters", onclick: () => {
        maxCost = maxInput = minContext = minOutput = releasedDays = 0;
        provider = "";
        providerSel.value = "";
        query = "";
        search.value = "";
        filters.clear();
        if (target !== "autocomplete" && target !== "edit") filters.add("tool-use");
        renderFilters();
        renderRanges();
        renderList();
      } }, icon("clear-all"), " Reset filters"),
    );
  }

  function renderList() {
    clear(listEl);
    const list = visible();
    countEl.textContent = `${list.length} models · estimated cost ${WORKLOAD[target].label}`;
    const current = modelFor(target);
    const frag = document.createDocumentFragment();
    for (const m of list) {
      const est = estimateCost(m, target);
      const tr = tier(est, target);
      const stats = modelStats(m.id);
      const fav = favs().includes(m.id);
      frag.append(h("div", {
        class: `mp-row ${m.id === selected ? "selected" : ""} ${m.id === current ? "current" : ""}`,
        onclick: () => { selected = m.id; renderList(); renderDetail(); },
        ondblclick: () => void use(m.id, target),
      },
        h("button", { class: `mp-star ${fav ? "on" : ""}`, title: fav ? "Remove from favorites" : "Add to favorites (shown in the chat dropdown)", onclick: async (e: MouseEvent) => { e.stopPropagation(); await toggleFavorite(m.id); renderList(); renderDetail(); } }, icon(fav ? "star-full" : "star-empty")),
        h("div", { class: "mp-name" },
          h("span", { class: "mp-model" }, m.name, m.id === current ? h("span", { class: "mp-current" }, "in use") : null),
          h("span", { class: "mp-id" }, m.id)),
        h("div", { class: "mp-tags" }, ...m.tags.filter((t) => TAG_LABELS[t]).slice(0, 3).map((t) => h("span", { class: "mp-tag", title: TAG_LABELS[t][1] }, TAG_LABELS[t][0]))),
        h("div", { class: "mp-price", title: "Input / output per 1M tokens" }, `${perM(m.input)} / ${perM(m.output)}`),
        h("div", { class: `mp-est ${tr.cls}`, title: `${tr.label}: about ${formatCost(est)} ${WORKLOAD[target].label}` }, h("span", { class: "dot" }), `≈${formatCost(est)}`),
        h("div", { class: "mp-speed", title: stats?.tpsN ? `Measured from ${stats.calls} of your requests` : "No measurements yet. Use the model and Kodu will measure it" },
          stats?.tpsN ? `${Math.round(stats.tps)} tok/s` : stats?.calls ? `${(stats.ttftMs / 1000).toFixed(1)}s` : "—"),
        h("div", { class: "mp-ctx", title: "Context window" }, ctx(m.context)),
        accessBadge(modelAccess(m.id)),
      ));
    }
    if (!list.length) frag.append(h("div", { class: "empty-view" }, "No models match these filters."));
    listEl.append(frag);
  }

  function renderDetail() {
    clear(detailEl);
    const m = modelInfo(selected) ?? models.find((x) => x.id === selected);
    if (!m) { detailEl.append(h("div", { class: "empty-view" }, "Select a model to see details.")); return; }
    const stats = modelStats(m.id);
    const fav = favs().includes(m.id);
    const access = modelAccess(m.id);
    const checkBtn = h("button", { class: "btn small", onclick: async () => {
      checkBtn.replaceChildren(icon("loading", "codicon-modifier-spin"), " Checking…");
      checkBtn.disabled = true;
      const r = await checkAccess(m.id);
      toast(r === "ok" ? `${m.name} works with your account.` : r === "restricted" ? `${m.name} needs paid Vercel credits.` : `${m.name} isn't available right now.`, r === "ok" ? "success" : "error", 3000);
      renderList();
      renderDetail();
    } }, icon("plug"), access ? " Check again" : " Check access");

    const parts: (HTMLElement | null)[] = [
      h("div", { class: "mp-d-head" },
        h("div", null, h("div", { class: "mp-d-name" }, m.name), h("div", { class: "mp-id" }, m.id)),
        h("span", { class: "spacer" }),
        h("button", { class: `mp-star big ${fav ? "on" : ""}`, title: fav ? "Remove from favorites" : "Add to favorites", onclick: async () => { await toggleFavorite(m.id); renderList(); renderDetail(); } }, icon(fav ? "star-full" : "star-empty"))),
      h("div", { class: "mp-d-meta muted small" }, [m.provider, m.released ? `released ${date(m.released)}` : "", m.knowledge ? `knowledge to ${m.knowledge}` : ""].filter(Boolean).join(" · ")),
      m.description ? h("p", { class: "mp-d-desc" }, m.description) : null,
      h("div", { class: "mp-d-grid" },
        h("span", null, "Input"), h("b", null, `${perM(m.input)} / 1M`),
        h("span", null, "Output"), h("b", null, `${perM(m.output)} / 1M`),
        m.cacheRead ? h("span", null, "Cached input") : null, m.cacheRead ? h("b", null, `${perM(m.cacheRead)} / 1M`) : null,
        h("span", null, "Context"), h("b", null, `${ctx(m.context)} tokens`),
        h("span", null, "Max output"), h("b", null, m.maxOutput ? `${ctx(m.maxOutput)} tokens` : "?"),
      ),
      h("div", { class: "mp-d-section" }, "Estimated cost"),
      h("div", { class: "mp-d-grid" }, ...TARGETS.flatMap((t) => [h("span", null, t.label), h("b", null, `${formatCost(estimateCost(m, t.id))} ${WORKLOAD[t.id].label.replace(/^per /, "/ ")}`)])),
      h("div", { class: "mp-d-section" }, "Your usage"),
      stats ? h("div", { class: "mp-d-grid" },
        h("span", null, "Requests"), h("b", null, String(stats.calls)),
        h("span", null, "First token"), h("b", null, stats.ttftMs ? `${(stats.ttftMs / 1000).toFixed(1)} s avg` : "—"),
        h("span", null, "Speed"), h("b", null, stats.tpsN ? `${Math.round(stats.tps)} tokens/s` : "—"),
        h("span", null, "Spent"), h("b", null, formatCost(stats.cost)))
        : h("div", { class: "muted small" }, "Not used yet. Kodu measures speed and cost as you use it."),
      h("div", { class: "mp-d-section" }, "Capabilities"),
      h("div", { class: "mp-tags wrap" }, ...(m.tags.length ? m.tags.map((t) => h("span", { class: "mp-tag", title: TAG_LABELS[t]?.[1] ?? t }, t)) : [h("span", { class: "muted small" }, "none listed")])),
      !m.tags.includes("tool-use") && (target === "agent" || target === "plan" || target === "ask")
        ? h("div", { class: "mp-warn" }, icon("warning"), " This model isn't listed as supporting tools, so Agent/Plan/Ask may not work with it.") : null,
      h("div", { class: "mp-d-section" }, "Access"),
      h("div", { class: "mp-d-access" }, accessBadge(access), checkBtn),
      h("div", { class: "mp-d-actions" },
        h("button", { class: "btn primary", onclick: () => use(m.id, target) }, icon("check"), ` Use for ${TARGETS.find((t) => t.id === target)!.label}`),
        h("div", { class: "mp-d-also muted small" }, "Also use for: ",
          ...TARGETS.filter((t) => t.id !== target).map((t) => h("a", { class: "mp-link", onclick: () => use(m.id, t.id, true) }, t.label)))),
    ];
    detailEl.append(...parts.filter((x): x is HTMLElement => !!x));
  }

  async function use(id: string, t: ModelTarget, stayOpen = false) {
    await setModelFor(t, id);
    if (!isFavorite(id)) await toggleFavorite(id);
    toast(`${TARGETS.find((x) => x.id === t)!.label} now uses ${shortName(id)}`, "success", 2000);
    if (stayOpen) { renderTargets(); renderList(); return; }
    close();
  }

  function renderAll() {
    renderTargets();
    renderFilters();
    renderRanges();
    renderList();
    renderDetail();
  }
  renderAll();

}
