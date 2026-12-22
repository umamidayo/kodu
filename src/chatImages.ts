import { basename, fs, imageMime, resolveInRoot } from "./api";
import { normalizeImage } from "./chatInput";
import { h, icon, iconButton } from "./ui";

export type ChatImage = { path: string; dataUrl: string };

// Markdown is untrusted. Never request remote URLs, UNC shares or paths above the project.
export function projectImagePath(root: string, ref: string) {
  let path: string;
  try { path = decodeURIComponent(ref.trim()); } catch { return null; }
  if (!/\.(png|jpe?g|webp|gif)$/i.test(path) || /^[\\/]/.test(path)
    || /[:\x00-\x1f]/.test(path.replace(/^[a-z]:[\\/]/i, ""))
    || path.split(/[\\/]/).includes("..")) return null;
  return resolveInRoot(root, path);
}

export async function projectImage(root: string, ref: string): Promise<ChatImage> {
  const path = projectImagePath(root, ref);
  if (!path) throw Error("Choose a PNG, JPEG, WebP or GIF inside this workspace.");
  const dataUrl = await normalizeImage("data:" + imageMime(path) + ";base64," + await fs.readBase64(path, root));
  return { path: ref, dataUrl };
}

function enlarge(src: string, label: string) {
  const dialog = h("dialog", { class: "chat-lightbox", "aria-label": label },
    h("img", { src, alt: label }), iconButton("close", "Close image", () => dialog.close()));
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

export function thumbnail({ path, dataUrl }: ChatImage, label = basename(path)) {
  const image = h("img", { alt: label, loading: "lazy", decoding: "async", src: dataUrl });
  return h("button", { class: "chat-thumbnail", title: path, "aria-label": "Enlarge " + label,
    onclick: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); enlarge(dataUrl, label); } }, image);
}

// Keep recent previews in memory. Only file names go into chat history.
const recent = new Map<object, ChatImage[]>();
export function rememberImages(message: object, images: ChatImage[]) {
  recent.set(message, images);
  if (recent.size > 6) recent.delete(recent.keys().next().value!);
}

export function receivedImages(message: object, names: string[]) {
  const images = recent.get(message);
  return h("div", { class: "chat-receipt" },
    h("span", { title: names.join("\n") }, icon("eye"), " Image" + (names.length > 1 ? "s" : "") + " sent to model · " + names.map(basename).join(", ")),
    images && h("div", { class: "chat-photos" }, ...images.map(image => thumbnail(image))));
}

/** Load local Markdown previews only as they enter the viewport. */
export function renderProjectImages(body: HTMLElement, root: string) {
  for (const slot of body.querySelectorAll<HTMLElement>("[data-project-image]")) {
    const ref = slot.dataset.projectImage!;
    if (!projectImagePath(root, ref)) continue;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void projectImage(root, ref).then(image => {
        slot.replaceWith(thumbnail(image, slot.textContent || basename(ref)));
      }).catch(() => { slot.title = "Image unavailable"; });
    });
    observer.observe(slot);
  }
}
