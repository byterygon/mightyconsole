// XML a SOAP request sends and gets back (DOC-41 §6; mockup s-request, s-fault), read in the browser.

const ENVELOPES = ["http://schemas.xmlsoap.org/soap/envelope/", "http://www.w3.org/2003/05/soap-envelope"];
/** A larger text is neither laid out nor searched for a fault: the page would wait for it. */
const MAX = 1024 * 1024;

const child = (of: Element | null | undefined, name: string) => [...(of?.children ?? [])].find((c) => c.localName === name);
const textOf = (of: Element | undefined) => of?.textContent?.trim() ?? "";

/** The SOAP 1.1 or 1.2 fault in an answer: its code and its words; null when it has none. */
export function faultOf(bytes: Uint8Array): { code: string; text: string } | null {
  if (bytes.length > MAX) return null;
  const text = new TextDecoder().decode(bytes);
  // SOAP forbids a DTD, and one could name entities that grow.
  if (!text.includes("Fault") || text.includes("<!DOCTYPE")) return null;
  const root = new DOMParser().parseFromString(text, "text/xml").documentElement;
  if (root.localName !== "Envelope" || !ENVELOPES.includes(root.namespaceURI ?? "")) return null;
  const fault = child(child(root, "Body"), "Fault");
  if (!fault) return null;
  const code = child(fault, "Code");
  const codes = code ? [child(code, "Value"), child(child(code, "Subcode"), "Value")] : [child(fault, "faultcode")];
  return { code: codes.map(textOf).filter(Boolean).join(", "), text: textOf(code ? child(child(fault, "Reason"), "Text") : child(fault, "faultstring")) };
}

/** Elements in elements that are laid out, as many as a WSDL may have; and how large the spaces may make the text. */
const MAX_DEPTH = 64;
const MAX_LAID_OUT = 4 * MAX;

/** `text` cut into tags, comments, CDATA, instructions and what stands between; null at the first one that does not end. Reads each character once. */
function partsOf(text: string): string[] | null {
  const parts: string[] = [];
  const mark = /[<>"']/g;
  for (let at = 0; at < text.length; ) {
    let end: number;
    const closed = [["<!--", "-->"], ["<![CDATA[", "]]>"], ["<?", "?>"]].find(([start]) => text.startsWith(start!, at));
    if (text[at] !== "<") {
      const next = text.indexOf("<", at);
      end = next < 0 ? text.length : next;
    } else if (closed) {
      const found = text.indexOf(closed[1]!, at + closed[0]!.length);
      if (found < 0) return null;
      end = found + closed[1]!.length;
    } else {
      mark.lastIndex = at + 1;
      let m = mark.exec(text);
      // A `>` in a value does not end the tag.
      while (m && (m[0] === '"' || m[0] === "'")) {
        const quote = text.indexOf(m[0], m.index + 1);
        if (quote < 0) return null;
        mark.lastIndex = quote + 1;
        m = mark.exec(text);
      }
      if (m?.[0] !== ">") return null;
      end = m.index + 1;
    }
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

/**
 * `text` laid out with two spaces, or null when that could change what it says: it is not well formed, has text or spaces beside
 * elements, or asks for its spaces to be kept. A line break between two tags is taken for layout, any other space for content.
 */
export function beautifyXml(text: string): string | null {
  if (text.length > MAX || text.includes("xml:space")) return null;
  const parts = partsOf(text);
  if (!parts) return null;
  const isText = (p: string | undefined) => p !== undefined && (!p.startsWith("<") || p.startsWith("<![CDATA["));
  const opens = (p: string | undefined) => p !== undefined && /^<[^!?/]/.test(p) && !p.endsWith("/>");
  const nameOf = (p: string) => /^<\/?([^\s/>]+)/.exec(p)?.[1];
  // Comments and instructions alone in an element stay on its line: a line break beside them would be its text.
  const alone = new Set<number>();
  for (let i = 0, from = -1; i < parts.length; i++) {
    const part = parts[i]!;
    if (opens(part)) from = i;
    else if (part.startsWith("</")) {
      if (from >= 0 && i > from + 1) for (let n = from + 1; n <= i; n++) alone.add(n);
      from = -1;
    } else if (!/^<[!?]/.test(part) || part.startsWith("<![CDATA[")) from = -1;
  }
  const open: (string | undefined)[] = [];
  let out = "";
  let rooted = false;
  for (const [i, part] of parts.entries()) {
    const before = parts[i - 1];
    const after = parts[i + 1];
    if (isText(part)) {
      if (opens(before) && after?.startsWith("</")) out += part;
      // XML's own white space only: a no-break space is text.
      else if (!/^[ \t\r\n]*$/.test(part) || (open.length > 0 && !part.includes("\n"))) return null;
      continue;
    }
    if (part.startsWith("<!") && !part.startsWith("<!--")) return null;
    if (part.startsWith("</") && open.pop() !== nameOf(part)) return null;
    // One element holds all the others.
    if (open.length === 0 && /^<[^!?/]/.test(part)) {
      if (rooted) return null;
      rooted = true;
    }
    const inline = alone.has(i) || part.startsWith("</") && (opens(before) || (isText(before) && opens(parts[i - 2])));
    out += inline ? part : `${out === "" ? "" : "\n"}${"  ".repeat(open.length)}${part}`;
    if (opens(part)) open.push(nameOf(part));
    if (open.length > MAX_DEPTH || out.length > MAX_LAID_OUT) return null;
  }
  return open.length === 0 && rooted ? out : null;
}
