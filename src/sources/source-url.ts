import type { SourceKind } from "./sources.types.js";

const SITES_HOST = "sites.google.com";
const DOCS_HOST = "docs.google.com";
const DOC_PATH = /^\/document\/d\/([A-Za-z0-9_-]{20,})(?:\/|$)/u;
const SITES_PATH = /^\/[^/]+\/[^/]+/u;

/**
 * Detects which kind of Source a URL points to. Only https Google Sites pages
 * (`sites.google.com/<domain>/<site>/...`) and Google Docs documents
 * (`docs.google.com/document/d/<id>/...`) are supported; anything else is null.
 */
export function detectSourceKind(url: URL): SourceKind | null {
  if (url.protocol !== "https:") return null;
  if (url.hostname === DOCS_HOST && DOC_PATH.test(url.pathname)) {
    return "google_doc";
  }
  if (url.hostname === SITES_HOST && SITES_PATH.test(url.pathname)) {
    return "google_sites";
  }
  return null;
}

/**
 * Builds the URL to download for a Source URL: the HTML export for Google
 * Docs, and the page URL without query or fragment for Google Sites.
 * @throws Error when the URL is not a supported Source URL.
 */
export function toFetchUrl(url: URL): URL {
  const kind = detectSourceKind(url);
  if (kind === "google_doc") {
    const id = DOC_PATH.exec(url.pathname)?.[1];
    return new URL(`https://${DOCS_HOST}/document/d/${id}/export?format=html`);
  }
  if (kind === "google_sites") {
    const fetchUrl = new URL(url.href);
    fetchUrl.search = "";
    fetchUrl.hash = "";
    fetchUrl.pathname = fetchUrl.pathname.replace(/\/+$/u, "");
    return fetchUrl;
  }
  throw new Error(`Unsupported source url: ${url.href}`);
}
