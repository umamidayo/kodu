import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state } from "./state";
import { backend, providers, type Provider } from "./providers";
import { cliIdleMs, cliStage, cliResult, codexInput, promptFor, parseReply, type FunctionTool, type ProviderResult } from "./providerProtocol";

export async function checkLogin(provider: Provider) {
  if (!state.settings["ai.planOnly"]) return;
  if (provider === "gemini") throw new Error("Gemini cannot confirm the billing method. Review plan login protection in Settings → AI.");
  await invoke("provider_login", { provider, custom: state.settings[providers[provider].path] });
}

type Activity = (stage?: string) => void;

async function run(provider: Provider, model: string, prompt: string, signal?: AbortSignal, images?: string[], activity?: Activity): Promise<ProviderResult> {
  if (state.settings["ai.planOnly"]) activity?.("Checking sign-in");
  await checkLogin(provider);
  if (signal?.aborted) throw new Error("Cancelled");
  const id = crypto.randomUUID();
  const { name, path } = providers[provider];
  let result: ProviderResult | undefined;
  // Some older Gemini CLIs pretty-print a single JSON response.
  const lines: string[] = [];
  const unlisten: (() => void)[] = [];
  try {
    return await new Promise<ProviderResult>((resolve, reject) => {
      let finished = false;
      const fail = (err: unknown) => {
        if (finished) return;
        finished = true;
        reject(new Error(`${name}: ${err instanceof Error ? err.message : String(err)}`));
      };
      const idleMs = activity ? cliIdleMs(state.settings["ai.cliIdleMinutes"]) : 240_000;
      let timer: number;
      const stop = () => {
        if (finished) return;
        void invoke("claude_cancel", { id }).catch(() => {});
        fail(signal?.aborted ? "Cancelled" : activity
          ? `Timed out after ${idleMs / 60_000} min without CLI output. The request was stopped. Retry, check your connection, or increase the CLI inactivity timeout in Settings → AI.`
          : "Timed out after 4 minutes waiting for a response.");
      };
      const reset = () => { window.clearTimeout(timer); timer = window.setTimeout(stop, idleMs); };
      const start = async () => {
        unlisten.push(await listen<{ id: string; line: string }>("claude-line", ({ payload }) => {
          if (payload.id !== id || finished) return;
          if (activity && payload.line.trim()) {
            reset();
            activity(cliStage(payload.line));
          }
          if (provider === "gemini") lines.push(payload.line);
          try { result = cliResult(provider, payload.line, result); }
          catch (err) { fail(err); void invoke("claude_cancel", { id }).catch(() => {}); }
        }));
        unlisten.push(await listen<{ id: string; code: number | null; stderr: string }>("claude-exit", ({ payload }) => {
          if (payload.id !== id || finished) return;
          try {
            if (!result && lines.length) result = cliResult(provider, lines.join("\n"));
            if (payload.code !== 0 || typeof result?.text !== "string") {
              return fail(payload.stderr.trim().slice(-800) || "No answer received. Check CLI installation and sign-in.");
            }
            finished = true;
            resolve(result);
          } catch (err) { fail(err); }
        }));
        if (signal?.aborted) return fail("Cancelled");
        activity?.("Waiting for CLI output");
        reset();
        signal?.addEventListener("abort", stop);
        unlisten.push(() => { window.clearTimeout(timer); signal?.removeEventListener("abort", stop); });
        await invoke("provider_run", { id, provider, custom: state.settings[path], model, prompt, images });
        if (signal?.aborted) void invoke("claude_cancel", { id }).catch(() => {});
      };
      void start().catch(fail);
    });
  } finally { unlisten.forEach(fn => fn()); }
}

export async function providerRequest(body: Record<string, unknown>, signal?: AbortSignal, activity?: Activity) {
  const id = String(body.model);
  const p = backend(id);
  if (p === "gateway" || p === "inherit" || p === "local") throw new Error("Choose a provider in Settings → AI.");
  const tools = (body.tools ?? []) as FunctionTool[];
  const model = id.slice(id.indexOf("/") + 1);
  const limit = body.max_tokens as number | undefined;
  let result: ProviderResult;
  const suggest = !!activity && state.settings["ai.chatSuggestions"];
  if (p === "ollama") {
    const messages = tools.length ? [{ role: "user", content: promptFor(body.messages, tools, limit, suggest) }] : body.messages;
    const id = crypto.randomUUID();
    const cancel = () => { void invoke("ai_cancel", { id }).catch(() => {}); };
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const res = await invoke<{ model?: string; message: {content: string}; prompt_eval_count: number; eval_count: number }>("ollama_chat", { id, model, messages, limit });
      result = { text: res.message.content, model: res.model, input: res.prompt_eval_count, output: res.eval_count };
    } finally { signal?.removeEventListener("abort", cancel); }
  } else if (p === "codex") {
    const { messages, images } = codexInput(body.messages);
    result = await run(p, model, promptFor(messages, tools, limit, suggest), signal, images, activity);
  } else result = await run(p, model, promptFor(body.messages, tools, limit, suggest), signal, undefined, activity);
  if (signal?.aborted) throw new Error("Cancelled");
  const usage = result.input == null ? undefined : { prompt_tokens: result.input, completion_tokens: result.output ?? 0 };
  return { delta: parseReply(result.text, tools), usage, model: result.model };
}
