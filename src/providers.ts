// The prefix is part of the stored model ID. A Gateway model such as
// openai/gpt-5.3-codex is deliberately distinct from a local Codex login.
export const providers = {
  codex: { name: "Codex", prefix: "codex-cli/", path: "codex.path", model: "default", setup: "https://developers.openai.com/codex/cli/" },
  claude: { name: "Claude Code", prefix: "claude-code/", path: "claudeCode.path", model: "sonnet", setup: "https://code.claude.com/docs/en/setup" },
  gemini: { name: "Gemini", prefix: "gemini-cli/", path: "gemini.path", model: "default", setup: "https://antigravity.google/docs/getting-started/?tab=cli" },
} as const;
export type Provider = keyof typeof providers;
export const cliIds = Object.keys(providers) as Provider[];
export type Backend = Provider | "ollama" | "gateway" | "local" | "inherit";

export function backend(id: string): Backend {
  if (!id) return "inherit";
  if (id === "local/title") return "local";
  if (id.startsWith("ollama/")) return "ollama";
  return cliIds.find(p => id.startsWith(providers[p].prefix)) ?? "gateway";
}

export function defaultModel(p: Backend, index = false) {
  if (p === "inherit") return "";
  if (p === "local") return "local/title";
  if (p === "ollama") return index ? "ollama/embeddinggemma" : "ollama/qwen2.5-coder:7b";
  if (p === "gateway") return index ? "openai/text-embedding-3-small" : "openai/gpt-5-mini";
  return providers[p].prefix + providers[p].model;
}

export function providerName(p: Backend) {
  if (p === "inherit") return "Same as Agent";
  if (p === "local") return "First message";
  if (p === "ollama") return "Ollama";
  if (p === "gateway") return "Vercel Gateway";
  return providers[p].name;
}

export function modelLabel(id: string) {
  const p = backend(id);
  const model = id.slice(id.indexOf("/") + 1);
  return providerName(p) + (model === "default" ? "" : " · " + model);
}

export const features = [
  ["ai.chatModel", "Agent chat"],
  ["ai.planModel", "Plan chat"],
  ["ai.askModel", "Ask chat"],
  ["ai.editModel", "Inline edits"],
  ["ai.commitModel", "Commit messages"],
  ["ai.mergeModel", "Merge conflicts"],
  ["ai.summaryModel", "Chat summaries"],
  ["ai.titleModel", "Chat titles"],
  ["ai.subagentModel", "Kodu sub-agents"],
  ["ai.autocompleteModel", "Autocomplete"],
  ["ai.indexModel", "Codebase embeddings"],
] as const;
export type Feature = typeof features[number][0];

export function preset(p: Provider) {
  const model = defaultModel(p);
  return { "ai.chatModel": model, "ai.planModel": "", "ai.askModel": "",
    "ai.subagentModel": "", "ai.editModel": model, "ai.commitModel": model,
    "ai.mergeModel": model, "ai.summaryModel": model, "ai.titleModel": "local/title" };
}

export function choices(key: Feature, gateway: boolean): Backend[] {
  const ids: Backend[] = key === "ai.indexModel" ? ["ollama"] : [...cliIds, "ollama"];
  if (key === "ai.titleModel") ids.unshift("local");
  if (["ai.planModel", "ai.askModel", "ai.subagentModel"].includes(key)) ids.unshift("inherit");
  if (gateway) ids.push("gateway");
  return ids;
}
