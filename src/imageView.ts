// Image viewer tab: shows image files with zoom (fit / 100% / wheel), size info and a transparency checkerboard.
import { invoke } from "@tauri-apps/api/core";
import { fs, basename, dirname, normalize, relative } from "./api";
import { state, bus } from "./state";
import { h, icon, iconButton, toast } from "./ui";
import { openCustomTab } from "./editor";

const views = new Map<string, { reload: () => void }>();
const key = (p: string) => normalize(p).toLowerCase();

/** URL for a local image, served by the preview server (keeps file:// out of the app). */
async function imageUrl(path: string): Promise<string> {
  const inRoot = state.root && key(path).startsWith(key(state.root) + "\\");
  const root = inRoot ? state.root! : dirname(path);
  const port = await invoke<number>("preview_serve", { root });
  const rel = relative(root, path);
  return `http://127.0.0.1:${port}/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

function formatBytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export async function openImage(path: string) {
  path = normalize(path);
  const id = `img:${key(path)}`;
  const existing = views.get(key(path));
  if (existing) {
    await openCustomTab({ id, title: basename(path), icon: "file-media", el: document.createElement("div") });
    return;
  }
  let url: string;
  let size = 0;
  try {
    url = await imageUrl(path);
    size = (await fs.stat(path)).size;
  } catch (err) {
    toast(`Can't open image: ${err}`, "error");
    return;
  }

  let zoom: number | "fit" = "fit";
  const img = h("img", { class: "img-view-img", draggable: false, alt: basename(path) });
  const info = h("span", { class: "muted small" }, "Loading…");
  const zoomLabel = h("span", { class: "img-zoom-label" }, "Fit");
  const stage = h("div", { class: "img-stage" }, img);

  const apply = () => {
    if (zoom === "fit") {
      img.style.width = "";
      img.style.maxWidth = "100%";
      img.style.maxHeight = "100%";
      zoomLabel.textContent = "Fit";
      stage.classList.add("fit");
    } else {
      img.style.maxWidth = "none";
      img.style.maxHeight = "none";
      img.style.width = `${Math.round(img.naturalWidth * zoom)}px`;
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
      stage.classList.remove("fit");
    }
  };
  const currentScale = () => (zoom === "fit" ? img.clientWidth / (img.naturalWidth || 1) : zoom);
  const zoomBy = (f: number) => { zoom = Math.max(0.05, Math.min(32, currentScale() * f)); apply(); };

  img.addEventListener("load", () => {
    info.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · ${formatBytes(size)}`;
    apply();
  });
  img.addEventListener("error", () => { info.textContent = "This image couldn't be displayed."; });
  stage.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  stage.addEventListener("dblclick", () => { zoom = zoom === "fit" ? 1 : "fit"; apply(); });

  const reload = () => { img.src = `${url}?t=${Date.now()}`; };
  const el = h("div", { class: "img-view" },
    h("div", { class: "md-bar" },
      icon("file-media", "md-bar-icon"),
      h("span", { class: "md-bar-path", title: path }, state.root ? relative(state.root, path) : path),
      info,
      h("span", { class: "spacer" }),
      iconButton("zoom-out", "Zoom out (Ctrl+wheel)", () => zoomBy(1 / 1.25)),
      zoomLabel,
      iconButton("zoom-in", "Zoom in (Ctrl+wheel)", () => zoomBy(1.25)),
      h("button", { class: "btn small", onclick: () => { zoom = "fit"; apply(); } }, "Fit"),
      h("button", { class: "btn small", onclick: () => { zoom = 1; apply(); } }, "100%"),
      iconButton("sparkle", "Attach to AI chat", () => bus.emit("chat-add-file", path))),
    stage);
  reload();
  views.set(key(path), { reload });
  await openCustomTab({ id, title: basename(path), tooltip: path, icon: "file-media", el, onClose: () => views.delete(key(path)) });
}

// Refresh open images when they change on disk.
bus.on("fs-changed", (p) => {
  for (const changed of (p as { paths?: string[] }).paths ?? []) views.get(key(changed))?.reload();
});
