// Local CLIs return final answers. For Kodu agent steps they can also propose
// named Kodu tools, which still go through the normal permission and review loop.
type Property = { type?: string; enum?: unknown[] };
export type FunctionTool = { function: { name: string; parameters?: { required?: string[]; properties?: Record<string, Property> } } };
export interface ProviderResult {
  text: string;
  model?: string;
  input?: number;
  output?: number;
}

/** Codex attaches files to a single prompt. Associate them only with the
 * latest user message, including any subsequent tool steps for that turn. */
export function codexInput(messages: unknown) {
  const images: string[] = [];
  if (!Array.isArray(messages)) return { messages, images };
  const latest = messages.findLastIndex(m => m?.role === "user");
  const textOnly = messages.map((m, i) => {
    if (!Array.isArray(m?.content)) return m;
    const content = m.content.map((part: { type: string; image_url?: { url?: string } }) => {
      if (part?.type !== "image_url") return part;
      if (i !== latest) return { type: "text", text: "[Earlier image omitted]" };
      const url = part.image_url?.url;
      if (!url || !/^data:image\/(png|jpe?g|webp|gif);base64,/.test(url))
        throw new Error("Attach PNG, JPEG, WebP or GIF images for Codex.");
      images.push(url);
      return { type: "text", text: "[Attached image " + images.length + "]" };
    });
    return { ...m, content };
  });
  return { messages: textOnly, images };
}

export function promptFor(messages: unknown, tools?: FunctionTool[], limit?: number) {
  const format = tools?.length
    ? 'You are the inference engine for Kodu. Respond only with a single JSON object. To answer use {"answer":"markdown text"}. To request Kodu tools use {"calls":[{"name":"read_file","arguments":{"path":"example.ts"}}]}. Use only tools in this list. Kodu will run them and send results on the next turn. Never invent a result.\n' + JSON.stringify(tools.map(t => t.function))
    : "Return only the requested text, without a preamble." + (limit ? ` Keep the response under ${limit} tokens.` : "");
  return `Do not use your own tools. The current directory is not the user's project. Follow the supplied system message.\n${format}\nConversation (JSON):\n${JSON.stringify(messages)}`;
}

function matches(value: unknown, schema?: Property) {
  if (schema?.enum && !schema.enum.includes(value)) return false;
  switch (schema?.type) {
    case "array": return Array.isArray(value);
    case "integer": return Number.isInteger(value);
    case "object": return !!value && typeof value === "object" && !Array.isArray(value);
    case "number": case "string": case "boolean": return typeof value === schema.type;
    default: return true;
  }
}

export function parseReply(text: string, tools: FunctionTool[]) {
  if (!tools.length) return { content: text };
  let reply;
  try { reply = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); }
  catch { return { content: text }; } // Plain answers are display-only.
  if (typeof reply?.answer === "string" || !Array.isArray(reply?.calls) || !reply.calls.length) {
    return { content: typeof reply?.answer === "string" ? reply.answer : text };
  }
  if (reply.calls.length > 32) throw new Error("Too many tool calls in one provider response.");
  const tool_calls = reply.calls.map((call: { name: string; arguments: unknown }, index: number) => {
    const tool = tools.find(t => t.function.name === call?.name);
    if (!tool) throw new Error(`Provider requested a tool unavailable in this mode: ${call?.name}`);
    const args = call.arguments;
    const schema = tool.function.parameters;
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        schema?.required?.some(k => !Object.hasOwn(args, k)) ||
        Object.entries(args).some(([key, value]) => !matches(value, schema?.properties?.[key]))) {
      throw new Error(`Invalid arguments for ${call.name}`);
    }
    return { index, id: crypto.randomUUID(), type: "function", function: { name: call.name, arguments: JSON.stringify(args) } };
  });
  return { content: "", tool_calls };
}

// Only accept final assistant text. Progress lines and tool output never
// become chat messages, edits or commit suggestions.
export function cliResult(provider: string, line: string, prior?: ProviderResult): ProviderResult | undefined {
  let e;
  try { e = JSON.parse(line); } catch { return prior; }
  if (provider === "codex") {
    if (e?.type === "item.completed" && e.item?.type === "agent_message") return { text: e.item.text, model: e.item.model ?? e.model };
    if (e?.type === "turn.failed") throw new Error(e.error?.message || "Codex turn failed.");
    if (prior && e?.type === "turn.completed") return { ...prior, model: e.model ?? prior.model, input: e.usage?.input_tokens, output: e.usage?.output_tokens };
  } else if (provider === "claude" && e?.type === "result") {
    if (e.is_error) throw new Error(e.result || "Claude Code failed.");
    return { text: e.result, input: e.usage?.input_tokens, output: e.usage?.output_tokens };
  } else if (provider === "gemini") {
    const result = e?.event === "result" ? e.result : e;
    if (result?.error) throw new Error(result.error.message || String(result.error));
    if (typeof result?.response === "string") {
      const ids = Object.keys(result.stats?.models ?? {});
      return { text: result.response, model: result.model ?? e.model ?? (ids.length === 1 ? ids[0] : undefined) };
    }
  }
  return prior;
}
