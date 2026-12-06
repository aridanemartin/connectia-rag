import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isHostAllowed,
  isPrivateAddress,
  SafeFetcher,
} from "../../../src/sources/safe-fetcher.js";
import type {
  LookupFn,
  SafeFetcherConfig,
} from "../../../src/sources/sources.types.js";

type Handler = Parameters<typeof createServer>[1];

let server: Server;
let base: string;
let handler: Handler;

beforeEach(async () => {
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><body>hola</body></html>");
  };
  server = createServer((req, res) => handler?.(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const publicLookup: LookupFn = async () => [
  { address: "93.184.216.34", family: 4 },
];

function makeFetcher(
  overrides: Partial<SafeFetcherConfig> = {},
  lookup: LookupFn = publicLookup,
) {
  return new SafeFetcher(
    {
      allowedHosts: ["127.0.0.1"],
      timeoutMs: 2000,
      maxBytes: 1024,
      allowLocalHttp: true,
      ...overrides,
    },
    lookup,
  );
}

describe("SafeFetcher", () => {
  it("ok returns html", async () => {
    const outcome = await makeFetcher().fetch(new URL(`${base}/page`));
    expect(outcome).toEqual({
      kind: "ok",
      finalUrl: new URL(`${base}/page`),
      html: "<html><body>hola</body></html>",
    });
  });

  it("500 is transient server_error", async () => {
    handler = (_req, res) => {
      res.writeHead(500).end();
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "transient",
      reason: "server_error",
    });
  });

  it("429 is transient server_error", async () => {
    handler = (_req, res) => {
      res.writeHead(429).end();
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "transient",
      reason: "server_error",
    });
  });

  it("abort after timeout is transient timeout", async () => {
    handler = () => {
      // never answers
    };
    const outcome = await makeFetcher({ timeoutMs: 100 }).fetch(
      new URL(`${base}/`),
    );
    expect(outcome).toEqual({ kind: "transient", reason: "timeout" });
  });

  it("an external abort propagates instead of being reported as timeout", async () => {
    handler = () => {
      // never answers
    };
    const controller = new AbortController();
    const pending = makeFetcher({ timeoutMs: 5000 }).fetch(
      new URL(`${base}/`),
      controller.signal,
    );
    setTimeout(() => controller.abort(new Error("shutdown")), 50);
    await expect(pending).rejects.toThrow("shutdown");
  });

  it("connection errors are transient network", async () => {
    await new Promise((resolve) => server.close(resolve));
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "transient",
      reason: "network",
    });
  });

  it("404 is not_found, 410 is gone, 401 is login", async () => {
    for (const [status, reason] of [
      [404, "not_found"],
      [410, "gone"],
      [401, "login"],
      [403, "login"],
    ] as const) {
      handler = (_req, res) => {
        res.writeHead(status).end();
      };
      expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
        kind: "persistent",
        reason,
      });
    }
  });

  it.each([
    "https://accounts.google.com/signin",
    "https://consent.google.com/ml",
  ])("redirect to %s is login", async (location) => {
    handler = (_req, res) => {
      res.writeHead(302, { location }).end();
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "persistent",
      reason: "login",
    });
  });

  it("redirect to other host is host_not_allowed", async () => {
    handler = (_req, res) => {
      res.writeHead(302, { location: "https://evil.example.com/x" }).end();
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "persistent",
      reason: "host_not_allowed",
    });
  });

  it("follows up to 3 redirects and rejects the 4th", async () => {
    handler = (req, res) => {
      const match = /^\/r(\d)$/u.exec(req.url ?? "");
      const step = match ? Number(match[1]) : -1;
      if (step >= 0 && step < 4) {
        res.writeHead(302, { location: `/r${step + 1}` }).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" }).end("fin");
    };
    expect(await makeFetcher().fetch(new URL(`${base}/r2`))).toMatchObject({
      kind: "ok",
      html: "fin",
    });
    expect(await makeFetcher().fetch(new URL(`${base}/r0`))).toEqual({
      kind: "persistent",
      reason: "too_many_redirects",
    });
  });

  it("host resolving to 10.0.0.5 is host_not_allowed", async () => {
    const lookup: LookupFn = async () => [{ address: "10.0.0.5", family: 4 }];
    const fetcher = makeFetcher(
      { allowedHosts: ["docs.google.com"], allowLocalHttp: false },
      lookup,
    );
    expect(
      await fetcher.fetch(new URL("https://docs.google.com/document/d/x")),
    ).toEqual({ kind: "persistent", reason: "host_not_allowed" });
  });

  it("rejects when any resolved address is private", async () => {
    const lookup: LookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "::ffff:127.0.0.1", family: 6 },
    ];
    const fetcher = makeFetcher(
      { allowedHosts: ["docs.google.com"], allowLocalHttp: false },
      lookup,
    );
    expect(
      await fetcher.fetch(new URL("https://docs.google.com/document/d/x")),
    ).toEqual({ kind: "persistent", reason: "host_not_allowed" });
  });

  it("literal private IPs and non-allowed initial hosts are host_not_allowed", async () => {
    const fetcher = makeFetcher({
      allowedHosts: ["10.0.0.5", "docs.google.com"],
      allowLocalHttp: false,
    });
    expect(await fetcher.fetch(new URL("https://10.0.0.5/"))).toEqual({
      kind: "persistent",
      reason: "host_not_allowed",
    });
    expect(await fetcher.fetch(new URL("https://example.com/"))).toEqual({
      kind: "persistent",
      reason: "host_not_allowed",
    });
  });

  it("blocks a hostname that re-resolves to a private address at connect time", async () => {
    let calls = 0;
    const rebinding: LookupFn = async () => {
      calls += 1;
      return [
        { address: calls === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 },
      ];
    };
    const fetcher = makeFetcher(
      { allowedHosts: ["docs.google.com"], allowLocalHttp: false },
      rebinding,
    );
    expect(
      await fetcher.fetch(new URL("https://docs.google.com/document/d/x")),
    ).toEqual({ kind: "transient", reason: "network" });
    expect(calls).toBe(2);
  });

  it("http is rejected unless SOURCE_ALLOW_LOCAL_HTTP", async () => {
    const outcome = await makeFetcher({ allowLocalHttp: false }).fetch(
      new URL(`${base}/`),
    );
    expect(outcome).toEqual({ kind: "persistent", reason: "host_not_allowed" });
  });

  it("local http is only allowed for 127.0.0.1", async () => {
    const fetcher = makeFetcher({ allowedHosts: ["localhost"] });
    expect(await fetcher.fetch(new URL("http://localhost:1/"))).toEqual({
      kind: "persistent",
      reason: "host_not_allowed",
    });
  });

  it("body over maxBytes is too_large", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.write("a".repeat(600));
      res.write("a".repeat(600));
      res.end();
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "persistent",
      reason: "too_large",
    });
  });

  it("declared content-length over maxBytes is too_large", async () => {
    handler = (_req, res) => {
      res.writeHead(200, {
        "content-type": "text/html",
        "content-length": "999999",
      });
      res.write("a");
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "persistent",
      reason: "too_large",
    });
  });

  it("application/pdf is not_html", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/pdf" }).end("%PDF");
    };
    expect(await makeFetcher().fetch(new URL(`${base}/`))).toEqual({
      kind: "persistent",
      reason: "not_html",
    });
  });
});

describe("isHostAllowed", () => {
  const allowed = ["sites.google.com", "*.googleusercontent.com"];

  it("wildcard *.googleusercontent.com matches doc-10-4k-docstext.googleusercontent.com", () => {
    expect(
      isHostAllowed("doc-10-4k-docstext.googleusercontent.com", allowed),
    ).toBe(true);
  });

  it("wildcard does not match the bare suffix or lookalikes", () => {
    expect(isHostAllowed("googleusercontent.com", allowed)).toBe(false);
    expect(isHostAllowed("evilgoogleusercontent.com", allowed)).toBe(false);
    expect(isHostAllowed("googleusercontent.com.evil.io", allowed)).toBe(false);
  });

  it("is case-insensitive and exact for plain hosts", () => {
    expect(isHostAllowed("Sites.Google.COM", allowed)).toBe(true);
    expect(isHostAllowed("x.sites.google.com", allowed)).toBe(false);
  });
});

describe("isPrivateAddress", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "::1",
    "::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "febf::1",
    "::ffff:10.0.0.1",
    "::ffff:7f00:1",
    "[::1]",
  ])("%s is private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    "93.184.216.34",
    "100.63.0.1",
    "100.128.0.1",
    "172.15.0.1",
    "172.32.0.1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
  ])("%s is public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});
