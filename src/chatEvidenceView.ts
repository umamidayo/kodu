import { h, icon } from "./ui";
import { turnEvidence, type Evidence, type EvidenceMessage } from "./chatEvidence";
import { readLog } from "./chatLogs";
import "./chatEvidence.css";

/** Retrieve output only when opened. Logs are plain text, even for HTML tools. */
export function logPanel(workspace: string, result: EvidenceMessage, label = "View saved output") {
  const panel = h("details", { class: "tool-log" }, h("summary", null, label));
  panel.ontoggle = async () => {
    if (!panel.open || panel.childElementCount > 1) return;
    const body = h("pre", { class: "tool-body" }, "Loading…");
    panel.append(body);
    const log = result.logRef ? await readLog(workspace, result.logRef).catch(() => undefined) : result.content;
    body.textContent = log ?? ("Saved log unavailable. Showing the chat excerpt.\n\n" + (result.content ?? ""));
  };
  return panel;
}

function evidenceRow(row: Evidence, workspace: string, open: (path: string) => void) {
  const counts = row.counts;
  const details = [row.exit !== undefined && "Exit " + row.exit, row.info,
    counts && [counts.passed + " passed", counts.failed + " failed", counts.skipped + " skipped"].join(" · ")].filter(Boolean);
  const label = row.path ? h("button", { class: "evidence-file", onclick: () => open(row.path!) }, row.label)
    : h("code", { title: row.label }, row.label);
  return h("div", { class: "evidence-row" },
    h("div", { class: "evidence-meta" }, h("strong", null, row.kind),
      h("span", { "data-status": row.status }, row.status),
      row.result ? logPanel(workspace, row.result, "Log") : null),
    label, details.length ? h("div", null, details.join(" · ")) : null);
}

export function verificationCard(workspace: string, messages: EvidenceMessage[],
  results: Map<string, EvidenceMessage>, open: (path: string) => void, save: () => void) {
  const { rows, edited } = turnEvidence(messages, results);
  if (!rows.length && !edited) return;
  const endpoint = messages.at(-1)!;
  const failed = rows.filter(r => r.status === "Failed" || r.status === "Timed out").length;
  const summary = h("span");
  const manual = h("select", { "aria-label": "Your manual verification" },
    h("option", { value: "" }, "Not checked"),
    h("option", { value: "confirmed" }, "I verified it"),
    h("option", { value: "issue" }, "I found an issue"));
  manual.value = endpoint.manualCheck ?? "";
  function update() {
    const note = endpoint.manualCheck === "confirmed" ? "Confirmed by you" : endpoint.manualCheck === "issue" ? "Issue reported by you" : "";
    const n = rows.length;
    summary.textContent = [n ? n + (n === 1 ? " result" : " results") : "No checks recorded",
      failed && failed + " failed", note].filter(Boolean).join(" · ");
    summary.dataset.status = failed || endpoint.manualCheck === "issue" ? "Failed" : "";
  }
  manual.onchange = () => {
    endpoint.manualCheck = manual.value === "confirmed" || manual.value === "issue" ? manual.value : undefined;
    update();
    save();
  };
  update();
  const card = h("details", { class: "turn-evidence" },
    h("summary", null, icon("beaker"), "Verification", summary, icon("chevron-right")));
  card.ontoggle = () => {
    if (!card.open || card.childElementCount > 1) return;
    for (const row of rows) card.append(evidenceRow(row, workspace, open));
    const desktop = rows.some(r => r.kind === "Desktop" && r.status === "Observed");
    card.append(h("div", { class: "evidence-footer" },
      desktop ? "Desktop actions recorded. Confirm the outcome manually." : "No native app check recorded.",
      h("label", null, "Manual check", manual)));
  };
  return card;
}
