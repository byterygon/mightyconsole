// The chart as a file (DOC-19 §4.1): the drawn SVG with its computed colours written into it, a
// legend under it (colour is never the only cue: the lines keep their dashes and markers) and the
// footer's line about which rows it is over. PNG is that SVG painted on a canvas, at twice the size.

const NS = "http://www.w3.org/2000/svg";
const PROPS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray", "stroke-linejoin", "font-family", "font-size", "font-variant-numeric"];

/** A copy of `source` that looks the same outside the page. */
function styled(source: Element): Element {
  const copy = source.cloneNode(true) as Element;
  const from = [source, ...source.querySelectorAll("*")];
  [copy, ...copy.querySelectorAll("*")].forEach((el, i) => {
    const style = getComputedStyle(from[i]!);
    for (const p of PROPS) {
      const v = style.getPropertyValue(p);
      if (v) el.setAttribute(p, v);
    }
    el.removeAttribute("class");
  });
  return copy;
}

/** The SVG of the chart under `root` (a `Chart`'s element), or `null` when nothing is drawn. */
export function chartSvg(root: HTMLElement, note: string): { text: string; width: number; height: number } | null {
  const plot = root.querySelector<SVGSVGElement>('[data-slot="chart-plot"] > svg');
  if (!plot) return null;
  const box = plot.viewBox?.baseVal;
  const width = box?.width || Number(plot.getAttribute("viewBox")?.split(" ")[2]) || 480;
  const height = box?.height || Number(plot.getAttribute("viewBox")?.split(" ")[3]) || 240;
  const style = getComputedStyle(root);
  const out = document.createElementNS(NS, "svg");
  const add = (name: string, attrs: Record<string, string | number>, text?: string) => {
    const el = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = text;
    out.append(el);
    return el;
  };
  const words = { "font-family": style.fontFamily || "sans-serif", "font-size": style.fontSize || "12px", fill: style.color || "black" };
  let y = height + 8;
  const items = [...root.querySelectorAll('[data-slot="chart-legend"] > li')];
  const total = y + items.length * 18 + 24;
  // The page's surface behind the chart, so a dark theme's light text stays readable.
  let surface: HTMLElement | null = root;
  while (surface && /^(transparent|rgba\(0, 0, 0, 0\))?$/.test(getComputedStyle(surface).backgroundColor)) surface = surface.parentElement;
  add("rect", { x: 0, y: 0, width, height: total, fill: surface ? getComputedStyle(surface).backgroundColor : "white" });
  const drawn = styled(plot);
  drawn.setAttribute("width", String(width));
  drawn.setAttribute("height", String(height));
  drawn.setAttribute("overflow", "visible");
  out.append(drawn);
  for (const item of items) {
    const swatch = item.querySelector("svg");
    if (swatch) {
      const mark = styled(swatch);
      mark.setAttribute("x", "8");
      mark.setAttribute("y", String(y + 4));
      mark.setAttribute("width", "16");
      mark.setAttribute("height", "4");
      mark.setAttribute("overflow", "visible");
      out.append(mark);
    }
    add("text", { x: 32, y: y + 10, ...words }, item.textContent ?? "");
    y += 18;
  }
  add("text", { x: 8, y: y + 14, ...words }, note);
  out.setAttribute("xmlns", NS);
  out.setAttribute("width", String(width));
  out.setAttribute("height", String(total));
  out.setAttribute("viewBox", `0 0 ${width} ${total}`);
  return { text: new XMLSerializer().serializeToString(out), width, height: total };
}

export async function pngOf(svg: { text: string; width: number; height: number }): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg.text], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    // Twice the size, less for a drawing past what a browser's canvas holds.
    const scale = Math.min(2, 16_000 / Math.max(svg.width, svg.height), Math.sqrt(100_000_000 / (svg.width * svg.height)));
    canvas.width = Math.ceil(svg.width * scale);
    canvas.height = Math.ceil(svg.height * scale);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
