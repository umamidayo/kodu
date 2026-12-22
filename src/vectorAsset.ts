// Keep generated art in image mode. Validate exported SVG too, so opening a
// saved copy as a standalone document cannot activate scripts or remote loads.
const shapes = new Set("svg g defs title desc rect circle ellipse line polyline polygon path text tspan linearGradient radialGradient stop clipPath mask".split(" "));
const NS = "http://www.w3.org/2000/svg";

export function staticSvg(source: string) {
  if (source.length > 200_000 || /<!DOCTYPE|<\?/i.test(source)) throw Error("Use a static SVG without a document type or XML processing instructions.");
  const xml = source.replace(/<svg(?=[\s>])([^>]*)>/, (whole, attrs) =>
    /\sxmlns\s*=/.test(attrs) ? whole : '<svg xmlns="' + NS + '"' + attrs + '>');
  const svg = new DOMParser().parseFromString(xml, "image/svg+xml").documentElement;
  if (svg.localName !== "svg" || svg.namespaceURI !== NS) throw Error("Invalid SVG document.");
  const items = [svg, ...svg.querySelectorAll("*")];
  if (items.length > 4096) throw Error("Simplify this SVG to at most 4096 elements.");
  for (const node of items) {
    if (node.namespaceURI !== NS || !shapes.has(node.localName)) throw Error("Unsupported SVG element " + node.localName + ". Use static shapes.");
    for (const attr of node.attributes) {
      if (/^(on|href$|style$|base$)/i.test(attr.localName) || /[\\]|\/\*/.test(attr.value) ||
          (/url\s*\(/i.test(attr.value) && !/^url\(#[\w.-]+\)$/.test(attr.value)))
        throw Error("Use inline SVG presentation attributes and local references only.");
    }
  }
  const viewBox = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  if (viewBox?.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0)
    throw Error("Include a valid SVG viewBox for a scalable preview.");
  const scale = 2048 / Math.max(viewBox[2], viewBox[3]);
  svg.setAttribute("width", String(Math.max(1, Math.round(viewBox[2] * scale))));
  svg.setAttribute("height", String(Math.max(1, Math.round(viewBox[3] * scale))));
  return new XMLSerializer().serializeToString(svg);
}

export async function vectorImage(source: string, title: string) {
  const image = new Image();
  image.alt = title;
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(staticSvg(source));
  await image.decode();
  return image;
}

export async function vectorPng(source: string) {
  const image = await vectorImage(source, "");
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(2048, image.naturalWidth);
  canvas.height = Math.min(2048, image.naturalHeight);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("PNG conversion unavailable.");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1];
}
