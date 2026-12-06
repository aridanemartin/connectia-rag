import { describe, expect, it } from "vitest";
import {
  detectSourceKind,
  toFetchUrl,
} from "../../../src/sources/source-url.js";

const DOC_URL =
  "https://docs.google.com/document/d/1525uY-ETdxrCrMxt_5yAB0y8CtMTaX-38VJpI6SY7Hs/edit?tab=t.0#heading=h.fu0zfusa5sr9";

describe("source url", () => {
  it("detects google_doc from edit url with tab and heading", () => {
    const url = new URL(DOC_URL);
    expect(detectSourceKind(url)).toBe("google_doc");
    expect(toFetchUrl(url).href).toBe(
      "https://docs.google.com/document/d/1525uY-ETdxrCrMxt_5yAB0y8CtMTaX-38VJpI6SY7Hs/export?format=html",
    );
  });

  it("detects google_sites and strips query and fragment", () => {
    const url = new URL(
      "https://sites.google.com/ieselrincon.es/ciberseguridad/inicio?authuser=0#top",
    );
    expect(detectSourceKind(url)).toBe("google_sites");
    expect(toFetchUrl(url).href).toBe(
      "https://sites.google.com/ieselrincon.es/ciberseguridad/inicio",
    );
  });

  it("rejects other urls", () => {
    expect(detectSourceKind(new URL("https://www.todofp.es/x"))).toBeNull();
    expect(detectSourceKind(new URL("http://sites.google.com/x"))).toBeNull();
    expect(
      detectSourceKind(new URL("https://docs.google.com/spreadsheets/d/abc")),
    ).toBeNull();
  });

  it("throws when asked to fetch an unsupported url", () => {
    expect(() => toFetchUrl(new URL("https://www.todofp.es/x"))).toThrow(Error);
  });

  it("rejects published-to-web docs and short ids", () => {
    const published = new URL(
      "https://docs.google.com/document/d/e/2PACX-1vTabcdefghijklmnop/pub",
    );
    expect(detectSourceKind(published)).toBeNull();
    expect(() => toFetchUrl(published)).toThrow(Error);
    expect(
      detectSourceKind(new URL("https://docs.google.com/document/d/abc/edit")),
    ).toBeNull();
  });

  it("normalizes sites urls with trailing slash and uppercase host", () => {
    const plain = toFetchUrl(
      new URL("https://sites.google.com/ieselrincon.es/ciberseguridad/inicio"),
    );
    const slash = toFetchUrl(
      new URL("https://sites.google.com/ieselrincon.es/ciberseguridad/inicio/"),
    );
    const upper = toFetchUrl(
      new URL("https://SITES.GOOGLE.COM/ieselrincon.es/ciberseguridad/inicio/"),
    );
    expect(slash.href).toBe(plain.href);
    expect(upper.href).toBe(plain.href);
    expect(
      toFetchUrl(new URL("https://sites.google.com/ieselrincon.es/site/")).href,
    ).toBe("https://sites.google.com/ieselrincon.es/site");
  });

  it("rejects a sites url with a single path segment", () => {
    expect(
      detectSourceKind(new URL("https://sites.google.com/ieselrincon.es")),
    ).toBeNull();
    expect(
      detectSourceKind(new URL("https://sites.google.com/ieselrincon.es/")),
    ).toBeNull();
  });
});
