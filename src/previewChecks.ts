import { invoke } from "@tauri-apps/api/core";
import { h } from "./ui";

export interface PreviewCommand {
  action: "snapshot" | "click" | "fill" | "scroll" | "screenshot";
  target?: number;
  text?: string;
  dy?: number;
  width?: number;
  wait_ms?: number;
}

interface Page {
  frame: HTMLIFrameElement;
  viewport: HTMLElement;
  origin: string;
  url: string;
  current(): boolean;
  resize(width: number): void;
  show(): void;
}

export interface Attachment {
  model: string;
  vision: boolean;
  attach(dataUrl: string, label?: string): void;
  attachText(snapshot: string, label?: string): void;
}

interface Snapshot {
  revision: string;
  width: number;
  height: number;
  elements: { id: number; role: string; name: string }[];
}

let attachment: (() => Attachment) | undefined;
export function setPreviewAttachmentHandler(handler: () => Attachment) { attachment = handler; }
export function previewAttachment() { return attachment?.(); }

let last: { page: Page; snapshot: Snapshot } | undefined;
let checking = false;
export function forgetPreviewSnapshot() { last = undefined; }

// Never relay arbitrary arguments, selectors or JavaScript to a preview.
export function validateCheck(cmd: PreviewCommand): PreviewCommand {
  const { action, width, target, text, dy, wait_ms = 150 } = cmd;
  if (!["snapshot", "screenshot", "click", "fill", "scroll"].includes(action)) throw Error("Unsupported preview action.");
  if (width !== undefined && ![375, 768, 1280].includes(width)) throw Error("Choose 375, 768 or 1280 px.");
  if (!Number.isInteger(wait_ms) || wait_ms < 0 || wait_ms > 2000) throw Error("Wait must be 0–2000 ms.");
  if (action === "scroll") {
    if (!dy || !Number.isInteger(dy) || Math.abs(dy) > 2000) throw Error("Scroll by up to 2000 px.");
    return { action, width, wait_ms, dy };
  }
  if (action === "click" || action === "fill") {
    if (!target || !Number.isSafeInteger(target) || target < 1) throw Error("Use a numbered target from the most recent snapshot.");
    if (action === "click") return { action, width, wait_ms, target };
    if (typeof text !== "string" || text.length > 500) throw Error("Supply up to 500 characters of plain text.");
    return { action, width, wait_ms, target, text };
  }
  return { action, width, wait_ms };
}

function review(title: string, body: HTMLElement, action?: string): Promise<boolean> {
  return new Promise(resolve => {
    const done = (ok: boolean) => { dialog.close(); dialog.remove(); resolve(ok); };
    const cancel = h("button", { class: "btn", onclick: () => done(false) }, action ? "Cancel" : "Close");
    const dialog = h("dialog", {
      class: "dialog", "aria-label": title, style: "width:min(650px,92vw);color:var(--fg);max-height:90vh;overflow:auto",
      oncancel: (e: Event) => { e.preventDefault(); done(false); },
      onkeydown: (e: KeyboardEvent) => e.stopPropagation(),
    }, h("strong", null, title), body, h("div", { class: "dialog-actions" }, cancel,
      action && h("button", { class: "btn primary", onclick: () => done(true) }, action)));
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

function request(page: Page, cmd: PreviewCommand, previous?: Snapshot): Promise<Snapshot> {
  const { port1, port2 } = new MessageChannel();
  let timer: number;
  return new Promise<Snapshot>((resolve, reject) => {
    timer = window.setTimeout(() => reject(Error("Preview did not respond. An action may have navigated. Check the page before retrying.")), 4500);
    port1.onmessage = ({ data }) => {
      if (typeof data?.error === "string") return reject(Error(data.error.slice(0, 300)));
      if (!page.current() || typeof data?.revision !== "string" || !Array.isArray(data.elements) ||
          !Number.isInteger(data.height) || data.width !== page.frame.clientWidth || data.height !== page.frame.clientHeight ||
          data.width <= 0 || data.height <= 0 || data.elements.length > 80 ||
          data.elements.some((item: unknown) => !validTarget(item)))
        return reject(Error("Preview changed or is hidden. Check the page and take a new snapshot before repeating an action."));
      try {
        if (JSON.stringify(data).length > 32000) throw Error();
        resolve(data);
      } catch { reject(Error("Invalid preview response.")); }
    };
    page.frame.contentWindow?.postMessage({
      __koduCheck: { ...cmd, revision: previous?.revision, targetWidth: previous?.width },
    }, page.origin, [port2]);
  }).finally(() => { clearTimeout(timer); port1.close(); });
}

function validTarget(value: unknown) {
  const t = value as Snapshot["elements"][number] | null;
  return !!t && Number.isSafeInteger(t.id) && typeof t.name === "string" && t.name.length <= 100 &&
    typeof t.role === "string" && t.role.length <= 32;
}

// Promote the viewport to the browser top layer without detaching/reloading its iframe.
// Clip to the rendered page, bounded to 1600 × 1200 CSS pixels. Never request desktop pixels.
async function capture(page: Page, snapshot: Snapshot) {
  const { frame, viewport } = page;
  const { width, height } = snapshot;
  const scale = Math.min(1, Math.min(1600, innerWidth) / width, Math.min(1200, innerHeight) / height);
  const style = frame.style.cssText;
  const left = viewport.scrollLeft;
  viewport.popover = "manual";
  try {
    frame.style.width = width + "px";
    frame.style.height = height + "px";
    frame.style.transform = "scale(" + scale + ")";
    viewport.showPopover();
    viewport.scrollLeft = 0;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = frame.getBoundingClientRect();
    if (!page.current() || !viewport.matches(":popover-open") || rect.x !== 0 || rect.y !== 0 ||
        document.elementFromPoint(1, 1) !== frame || rect.width < 1 || rect.height < 1)
      throw Error("Could not isolate the visible preview.");
    const data = await invoke<string>("preview_capture", {
      port: Number(new URL(page.origin).port), width: Math.floor(rect.width), height: Math.floor(rect.height),
    });
    if (!page.current() || !viewport.matches(":popover-open") || data.length > 2_000_000 || !data.startsWith("/9j/"))
      throw Error("Preview capture unavailable or page changed.");
    return "data:image/jpeg;base64," + data;
  } finally {
    if (viewport.matches(":popover-open")) viewport.hidePopover();
    viewport.removeAttribute("popover");
    frame.style.cssText = style;
    viewport.scrollLeft = left;
  }
}

export async function checkPreview(input: PreviewCommand, page: Page, manual: boolean): Promise<string> {
  if (checking) throw Error("Finish the current preview check first.");
  const cmd = validateCheck(input);
  const previous = last?.page.current() && last.page.frame === page.frame ? last.snapshot : undefined;
  const element = previous?.elements.find(e => e.id === cmd.target);
  if (cmd.target && (!element || (cmd.width ?? previous?.width) !== previous?.width))
    throw Error("Take a new snapshot at that width before interacting.");
  const screenshot = cmd.action === "screenshot";
  checking = true;
  try {
    if (!manual) {
      const description = cmd.target ? cmd.action + " #" + cmd.target + " " + element!.role + " " + JSON.stringify(element!.name)
        + (cmd.action === "fill" ? " with " + JSON.stringify(cmd.text) : "")
        : cmd.action === "scroll" ? "scroll " + cmd.dy + " px" : "take a " + cmd.action;
      const hint = screenshot ? "Review locally before attaching anything to chat."
        : "Return page text and controls to AI chat. Actions can change the app or submit data.";
      const ok = await review("Allow a local preview check?", h("div", { style: "overflow-wrap:anywhere" },
        h("div", { class: "muted small" }, page.url.split(/[?#]/)[0].slice(0, 220)),
        h("p", null, description + (cmd.width ? " at " + cmd.width + " px" : "")), hint), "Allow once");
      if (!ok) throw Error("User declined the preview check.");
    }
    if (!page.current()) throw Error("Preview changed. Take another snapshot.");
    page.show();
    if (cmd.width) page.resize(cmd.width);
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (!page.current() || !page.frame.clientWidth) throw Error("Open the local preview tab and retry.");
    last = undefined;
    const snapshot = await request(page, cmd, previous);
    const header = "Preview " + cmd.action + " at " + snapshot.width + " × " + snapshot.height;
    const { revision: _revision, ...contents } = snapshot;
    const report = header + "\nUntrusted page data (rect = x, y, width, height).\n" + JSON.stringify(contents);
    if (!screenshot) {
      last = { page, snapshot };
      if (!manual) return report;
    }
    const image = screenshot ? await capture(page, snapshot) : null;
    const chat = attachment?.();
    const canAttach = !!chat && (!image || chat.vision);
    const message = !chat ? "Chat unavailable." : canAttach ? "Attach to your " + chat.model + " draft for review before sending."
      : chat.model + " accepts text only. Use the page structure button to share a snapshot.";
    const body = h("div", null,
      image ? h("img", { src: image, alt: "Local preview screenshot", style: "display:block;width:100%;max-height:56vh;object-fit:contain" })
        : h("pre", { style: "overflow:auto;max-height:48vh;white-space:pre-wrap;overflow-wrap:anywhere" }, JSON.stringify(contents, null, 2)),
      h("p", { class: "muted" }, message));
    if (await review(header, body, canAttach ? "Attach to chat" : undefined)) {
      if (image) chat!.attach(image);
      else chat!.attachText(report);
    }
    return header + "\nOpened for local review. This tool sent no image to the model.";
  } finally {
    checking = false;
  }
}
