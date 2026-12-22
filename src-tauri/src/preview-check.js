// Runs only in the preview document, inside the console bridge's existing closure.
// No DOM nodes or live objects cross the frame boundary. Targets expire on each read.
let targets = new Map();
let revision;
let nextId = 0;
function nameOf(node) {
  return (node.getAttribute("aria-label") || node.getAttribute("placeholder") ||
    node.getAttribute("title") || node.getAttribute("alt") ||
    (node.matches("input,textarea,select") ? node.labels?.[0]?.innerText : node.innerText) || "")
    .replace(/\s+/g, " ").trim().slice(0, 100);
}
function bounds(node) {
  const {x, y, width, height} = node.getBoundingClientRect();
  if (x + width <= 0 || y + height <= 0 || x >= innerWidth || y >= innerHeight ||
      !width || !height || !node.checkVisibility({opacityProperty: true, visibilityProperty: true})) return null;
  return [x, y, width, height].map(Math.round);
}
function visibleText() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let result = "";
  for (let n = 0; n < 3000 && result.length < 2500; n++) {
    const text = walker.nextNode();
    if (!text) break;
    const node = text.parentElement;
    if (!node || !text.data.trim() || node.closest("script,style,noscript,textarea,select,[contenteditable]") || !bounds(node)) continue;
    result += text.data.trim().slice(0, 500) + " ";
  }
  return result.slice(0, 2500).trim();
}
function inspect() {
  targets = new Map();
  const elements = [];
  const candidates = document.querySelectorAll("button,a[href],input,select,textarea,summary,h1,h2,h3,img,[role],[tabindex]");
  let i = 0;
  for (; i < Math.min(candidates.length, 2000) && elements.length < 80; i++) {
    const node = candidates[i];
    if (node.matches("input[type=password],input[type=file],[contenteditable]")) continue;
    const rect = bounds(node);
    if (!rect) continue;
    const name = nameOf(node);
    const role = (node.getAttribute("role") || node.localName).slice(0, 32);
    const disabled = node.matches(":disabled,[aria-disabled=true]");
    const id = ++nextId;
    elements.push({ id, role, name, rect, disabled: disabled || undefined, expanded: node.getAttribute("aria-expanded")?.slice(0, 5) });
    targets.set(id, {node, name});
  }
  revision = crypto.randomUUID();
  return {revision, width: innerWidth, height: innerHeight, scrollY, scrollWidth: document.documentElement.scrollWidth,
    title: document.title.slice(0, 150), text: visibleText(), elements, truncated: i < candidates.length};
}
function interact(cmd) {
  if (cmd.action === "snapshot" || cmd.action === "screenshot") return;
  if (cmd.action === "scroll") {
    scrollBy({top: cmd.dy, behavior: "instant"});
    return;
  }
  const target = targets.get(cmd.target);
  const node = target?.node;
  if (!node?.isConnected || cmd.revision !== revision || target.name !== nameOf(node) ||
      !bounds(node) || innerWidth !== cmd.targetWidth || node.matches(":disabled,[aria-disabled=true]"))
    throw Error("Target changed or unavailable. Take another snapshot.");
  const rect = node.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  if (!node.contains(hit)) throw Error("Target obscured or clipped. Scroll or take another snapshot.");
  targets.clear();
  if (cmd.action === "click") {
    const link = node.closest("a[href]");
    if (link && (link.origin !== location.origin || link.target && link.target !== "_self" || link.hasAttribute("download")))
      throw Error("Only same-preview links can be clicked.");
    if (node.closest("input[type=password],input[type=file],label[for]") || typeof node.click !== "function")
      throw Error("Unsupported click target.");
    node.click();
  } else if (cmd.action === "fill") {
    if (!node.matches("textarea,input[type=text],input[type=search],input:not([type])") || node.readOnly ||
        typeof cmd.text !== "string" || cmd.text.length > 500) throw Error("Choose an editable text or search field.");
    const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(node, cmd.text);
    node.dispatchEvent(new Event("input", {bubbles: true}));
    node.dispatchEvent(new Event("change", {bubbles: true}));
  } else throw Error("Unsupported action.");
}
addEventListener("message", async e => {
  const cmd = e.data?.__koduCheck;
  if (parent === window || e.source !== parent || !cmd || !e.ports[0]) return;
  // A preview server may also be opened in the user's regular browser.
  // Never accept control messages from arbitrary sites that embed a local URL.
  if (!/^(https?:\/\/tauri\.localhost|tauri:\/\/localhost|http:\/\/(localhost|127\.0\.0\.1):\d+)$/.test(e.origin)) return;
  const reply = e.ports[0];
  try {
    interact(cmd);
    await new Promise(resolve => setTimeout(resolve, cmd.wait_ms));
    reply.postMessage(inspect());
  } catch (err) {
    reply.postMessage({error: String(err).slice(0, 300)});
  } finally {
    reply.close();
  }
});
