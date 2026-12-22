import type { ChatMessage } from "./ai";

type Message = ChatMessage & { suggestion?: string; error?: string; display?: string };

// A suggestion is plain display text. Never insert a slash command, mention,
// hidden instruction, or a second line into the composer.
export function suggestionText(value: unknown) {
  if (typeof value !== "string" || value.length > 96 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>@]/u.test(value)) return "";
  const text = value.trim();
  return text && !text.startsWith("/") ? text : "";
}

export function nextSuggestion(messages: Message[], mode: "agent" | "ask" | "plan") {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || last.error || last.tool_calls?.length || !last.content?.trim()) return "";
  if (/^(?:~~~|```)kodu-options\b/m.test(last.content)) return "";
  const previous = messages.findLast(m => m.role === "user");
  const request = (previous?.display ?? previous?.content ?? "").trim().toLowerCase();
  const offered = suggestionText(last.suggestion);
  if (offered && offered.toLowerCase() !== request) return offered;
  const answer = last.content.slice(-3000);
  if (answer.trimEnd().endsWith("?")) return "";
  const candidates: string[] = [];
  if (/kodu-(html|jsx|svg)\b/.test(answer)) candidates.push("Show me another variation of this design.");
  if (/\b(?:tests? failed|failing tests?|build failed)\b/i.test(answer)) {
    candidates.push(mode === "agent" ? "Find the cause of the failure and fix it." : "What caused the failure?");
  }
  if (mode === "plan") candidates.push("What risks should we address before starting?");
  if (mode === "agent" && /\b(?:changed|fixed|implemented|updated|added)\b/i.test(answer)) {
    candidates.push("Review the changes for regressions.", "How can I verify this locally?");
  }
  if (mode === "ask") candidates.push("Show me an example in this project.");
  candidates.push("What would you recommend doing next?", "What edge cases should I consider?");
  return candidates.find(text => text.toLowerCase() !== request) ?? "";
}

// Re-evaluate the actual draft and selection on Tab, even after a programmatic edit.
export function suggestionSuffix(text: string, input: HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd } = input;
  if (!text || value.length >= text.length || selectionStart !== value.length || selectionEnd !== value.length) return "";
  return text.slice(0, value.length).toLowerCase() === value.toLowerCase() ? text.slice(value.length) : "";
}
