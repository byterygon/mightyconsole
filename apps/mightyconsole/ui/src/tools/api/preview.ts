// Preview of a response's HTML (security, DOC-30 OQ 92). No imports: scripts/browser-check.ts loads it too.

/**
 * The document of the preview's frame (security, DOC-30 OQ 92). Its own policy stands before the
 * response's HTML, so nothing is fetched, not even from this server; the frame's empty `sandbox`
 * and the page's `frame-src 'none'` hold scripts, forms and links.
 */
export const previewDocument = (html: string): string => `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">${html}`;
