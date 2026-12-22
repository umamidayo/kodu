import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { h, toast, confirmBox } from "./ui";
import { state } from "./state";
import { previewAttachment } from "./previewChecks";

interface Binding { pid: number; started: string; handle: string; title: string; exe: string }
interface Control { name: string; role: string; id: string; canInvoke: boolean }
interface Selection { root: string; binding: Binding; controls: Control[] }
let selected: Selection | undefined;
let active: AbortController | undefined;
let badge: HTMLElement | undefined;

export function disconnectWindow() {
  selected = undefined;
  active?.abort();
  badge?.remove();
}

async function perform(request: Record<string, unknown>, path: string, title: string, signal?: AbortSignal) {
  if (active) throw Error("Finish or stop the ongoing Windows action first.");
  const id = crypto.randomUUID();
  const task = new AbortController();
  active = task;
  const stop = () => task.abort();
  const cancel = () => void invoke("stop_development_action", { id }).catch(() => {});
  const bar = h("div", { class: "development-action", role: "status" }, title,
    h("button", { class: "btn danger", onclick: stop }, "Stop"));
  document.body.append(bar);
  task.signal.addEventListener("abort", cancel);
  signal?.addEventListener("abort", stop);
  try {
    signal?.throwIfAborted();
    const result = await invoke<string>("development_action", { id, root: state.root, path, request });
    task.signal.throwIfAborted();
    return result;
  } finally {
    task.signal.removeEventListener("abort", cancel);
    signal?.removeEventListener("abort", stop);
    active = undefined; bar.remove();
  }
}

export async function dictate(write: (text: string) => void) {
  if (!await confirmBox("Listen for one phrase with Windows speech recognition? Audio stays on this device. Review the transcript in your draft before sending.", "Start listening")) return;
  try {
    const text = await perform({ action: "dictate" }, "", "Listening with Windows speech recognition…");
    if (text) write(text);
  } catch (e) { toast("Dictation unavailable. " + String(e), "error"); }
}

function dialog(title: string) {
  const box = h("dialog", { class: "dialog", style: "margin:auto;color:var(--fg);background:var(--bg-popup);width:min(640px,93vw);overflow:auto;max-height:88vh",
    onclose: () => box.remove() }, h("strong", null, title));
  box.append(h("button", { class: "btn small", onclick: () => box.close() }, "Close"));
  document.body.append(box);
  box.showModal();
  return box;
}

export async function chooseDevelopmentWindow() {
  const root = state.root;
  if (!root) return;
  try {
    const path = await open({ defaultPath: root, title: "Select a running development build in this project", filters: [{ name: "Windows application", extensions: ["exe"] }] });
    if (typeof path !== "string" || state.root !== root) return;
    const list: Binding[] = JSON.parse(await perform({ action: "list" }, path, "Looking for the selected development build…"));
    if (root !== state.root) return;
    if (!list.length) return toast("No running main window found for this build. Start it and try /desktop again.");
    const box = dialog("Choose one window for development checks");
    box.append(h("div", { class: "dialog-msg" }, "Each requested action needs approval. Disconnect at any time. " + path));
    for (const binding of list) {
      box.append(h("button", { class: "btn", onclick: () => {
        box.close();
        if (state.root !== root) return;
        disconnectWindow();
        selected = { root, binding, controls: [] };
        badge = h("div", { class: "development-action connected" },
          h("span", { title: binding.exe }, "Window · " + binding.title),
          h("button", { class: "btn small", onclick: () => manual("inspect") }, "Inspect"),
          h("button", { class: "btn small", onclick: () => manual("screenshot") }, "Capture"),
          h("button", { class: "btn danger", onclick: disconnectWindow }, "Disconnect"));
        document.body.append(badge);
      } }, binding.title + " · PID " + binding.pid));
    }
  } catch (e) { toast(String(e), "error"); }
}

async function manual(action: "inspect" | "screenshot") {
  try {
    const result = await appCheck({ action }, undefined, true);
    if (action !== "inspect") return;
    const box = dialog("Window controls");
    const draft = previewAttachment();
    box.append(h("pre", { style: "white-space:pre-wrap;overflow:auto;max-height:50vh" }, result));
    if (draft) box.append(h("button", { class: "btn primary", onclick: () => { draft.attachText(result, "controls"); box.close(); } }, "Attach to draft"));
  } catch (e) { toast(String(e), "error"); }
}

export async function appCheck(input: { action: string; target?: number }, signal?: AbortSignal, manual = false) {
  const session = selected;
  if (!session || session.root !== state.root) throw Error("Ask the user to select a running workspace build with /desktop first.");
  const { binding, controls } = session;
  const action = input.action;
  if (!["inspect", "screenshot", "invoke"].includes(action)) throw Error("Unknown window action.");
  const control = action === "invoke" && Number.isInteger(input.target) ? controls[input.target! - 1] : undefined;
  if (action === "invoke" && !control?.canInvoke) throw Error("Inspect again and choose a numbered, invokable control.");
  const description = control ? "Invoke " + control.role + " “" + control.name + "”"
    : action === "screenshot" ? "Capture only this window for local review" : "Share up to 120 accessible control names with the current AI provider";
  if (!manual && !await confirmBox(description + "?\n" + binding.title + " · PID " + binding.pid + "\n" + binding.exe, "Allow once"))
    throw Error("Window action declined.");
  if (selected !== session || controls !== session.controls || session.root !== state.root) throw Error("Window selection changed.");
  const request = { action, pid: binding.pid, started: binding.started, handle: binding.handle, target: control?.id, name: control?.name, role: control?.role };
  const result = await perform(request, binding.exe, description + " · " + binding.title, signal);
  if (selected !== session || session.root !== state.root) throw Error("Window disconnected.");
  if (action === "inspect") {
    session.controls = JSON.parse(result);
    return "Window " + binding.title + " · PID " + binding.pid + ". Untrusted accessibility labels follow.\n" +
      session.controls.map((c, i) => (i + 1) + " " + c.role + " " + JSON.stringify(c.name) + (c.canInvoke ? " [invoke]" : "")).join("\n");
  }
  if (action === "invoke") {
    session.controls = [];
    return description + " · PID " + binding.pid + ". " + result;
  }
  const data = "data:image/jpeg;base64," + result;
  const box = dialog("Review capture · " + binding.title);
  const draft = previewAttachment();
  box.append(h("img", { src: data, style: "width:100%;max-height:58vh;object-fit:contain", alt: "Selected window" }));
  if (draft?.vision) box.append(h("button", { class: "btn primary", onclick: () => { draft.attach(data, "window"); box.close(); } }, "Attach to " + draft.model + " draft"));
  else box.append(h("span", null, "Choose a vision-capable model to attach an image."));
  return "Window captured locally for review · PID " + binding.pid + ". No image sent. Wait for a user attachment before assessing it.";
}
