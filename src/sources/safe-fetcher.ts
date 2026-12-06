import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import type {
  FetchOutcome,
  LookupFn,
  PersistentFetchReason,
  SafeFetcherConfig,
  SourceFetcher,
} from "./sources.types.js";

const MAX_REDIRECTS = 3;
const LOGIN_HOSTS = new Set(["accounts.google.com", "consent.google.com"]);
const LOCAL_HTTP_HOST = "127.0.0.1";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const defaultLookup: LookupFn = (hostname) =>
  dnsLookup(hostname, { all: true });

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function isPrivateIPv4Octets(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function parseIPv6Groups(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/u.exec(text);
  if (dotted) {
    const [, a, b, c, d] = dotted.map(Number);
    const high = ((a ?? 0) << 8) | (b ?? 0);
    const low = ((c ?? 0) << 8) | (d ?? 0);
    text = `${text.slice(0, dotted.index)}${high.toString(16)}:${low.toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [
    ...head,
    ...(halves.length === 2 ? Array(missing).fill("0") : []),
    ...tail,
  ].map((group) => Number.parseInt(group, 16));
  return groups.some((group) => Number.isNaN(group)) ? null : groups;
}

/**
 * True when an IP literal is loopback, private, link-local, CGNAT or
 * unspecified (IPv4 and IPv6, including IPv4-mapped IPv6). Anything that is
 * not a valid IP literal is treated as private (fail closed).
 */
export function isPrivateAddress(rawAddress: string): boolean {
  const address = stripBrackets(rawAddress);
  const version = isIP(address.split("%")[0] ?? "");
  if (version === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return isPrivateIPv4Octets(a, b);
  }
  if (version === 6) {
    const groups = parseIPv6Groups(address);
    if (!groups) return true;
    const [g0 = 0, , , , , g5 = 0, g6 = 0, g7 = 0] = groups;
    const leadingZero = groups.slice(0, 5).every((group) => group === 0);
    if (leadingZero && (g5 === 0xffff || g5 === 0)) {
      // ::, ::1, ::a.b.c.d and ::ffff:a.b.c.d
      if (g5 === 0 && g6 === 0 && g7 <= 1) return true;
      return isPrivateIPv4Octets(g6 >> 8, g6 & 0xff);
    }
    return (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80;
  }
  return true;
}

/**
 * Matches a hostname against an allow-list of exact hosts and `*.suffix`
 * wildcards. A wildcard matches any subdomain, never the bare suffix or a
 * lookalike such as `evilsuffix`. Case-insensitive.
 */
export function isHostAllowed(
  hostname: string,
  allowedHosts: string[],
): boolean {
  const host = stripBrackets(hostname).toLowerCase();
  return allowedHosts.some((entry) => {
    const pattern = entry.toLowerCase();
    if (pattern.startsWith("*.")) {
      return (
        host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1
      );
    }
    return host === pattern;
  });
}

/**
 * Downloads the HTML of a Source URL under strict SSRF controls: https only
 * (plus 127.0.0.1 over http in tests), allow-listed hosts, manual redirect
 * following with every hop re-validated, no private resolved addresses (also
 * enforced at connect time to defeat DNS rebinding), and bounded time and
 * size. Failures are classified as transient or persistent, never thrown,
 * except an abort of the caller's own signal. Key method: fetch(url, signal).
 */
export class SafeFetcher implements SourceFetcher {
  private readonly agent: Agent;

  /**
   * @param config Allow-list, timeout, size limit and local-http switch.
   * @param lookup DNS resolver; injected in tests. Also pins the connection
   * address, so the address that was validated is the one that is used.
   */
  constructor(
    private readonly config: SafeFetcherConfig,
    private readonly lookup: LookupFn = defaultLookup,
  ) {
    this.agent = new Agent({
      connect: {
        lookup: (hostname, options, callback) => {
          this.resolveSafe(hostname).then(
            (addresses) => {
              if (options.all) {
                callback(null, addresses);
              } else {
                const [first] = addresses;
                callback(null, first?.address ?? "", first?.family ?? 4);
              }
            },
            (error: unknown) =>
              callback(
                error instanceof Error ? error : new Error(String(error)),
                "",
                4,
              ),
          );
        },
      },
    });
  }

  /**
   * Fetches `url` and returns its HTML or a classified failure.
   * @throws The reason of `signal` when the caller aborts it.
   */
  async fetch(url: URL, signal?: AbortSignal): Promise<FetchOutcome> {
    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await this.run(url, combined);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (timeout.aborted) return { kind: "transient", reason: "timeout" };
      return { kind: "transient", reason: "network" };
    }
  }

  private async run(startUrl: URL, signal: AbortSignal): Promise<FetchOutcome> {
    let current = startUrl;
    for (let redirects = 0; ; redirects++) {
      const rejection = await this.validate(current);
      if (rejection) return { kind: "persistent", reason: rejection };

      const response = await undiciFetch(current, {
        redirect: "manual",
        signal,
        dispatcher: this.agent,
        headers: { accept: "text/html,application/xhtml+xml" },
      });

      const { status } = response;
      if (REDIRECT_STATUSES.has(status)) {
        await response.body?.cancel();
        if (redirects >= MAX_REDIRECTS) {
          return { kind: "persistent", reason: "too_many_redirects" };
        }
        const location = response.headers.get("location");
        if (!location) return { kind: "transient", reason: "network" };
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return { kind: "persistent", reason: "host_not_allowed" };
        }
        if (LOGIN_HOSTS.has(next.hostname.toLowerCase())) {
          return { kind: "persistent", reason: "login" };
        }
        current = next;
        continue;
      }

      if (status >= 200 && status < 300) {
        return this.readHtml(response, current);
      }
      await response.body?.cancel();
      return this.classifyStatus(status);
    }
  }

  /** Non-2xx, non-redirect statuses. Other 4xx are persistent not_found. */
  private classifyStatus(status: number): FetchOutcome {
    if (status === 404) return { kind: "persistent", reason: "not_found" };
    if (status === 410) return { kind: "persistent", reason: "gone" };
    if (status === 401 || status === 403) {
      return { kind: "persistent", reason: "login" };
    }
    if (status === 429 || status >= 500) {
      return { kind: "transient", reason: "server_error" };
    }
    if (status >= 400) return { kind: "persistent", reason: "not_found" };
    return { kind: "transient", reason: "server_error" };
  }

  private async readHtml(
    response: Awaited<ReturnType<typeof undiciFetch>>,
    finalUrl: URL,
  ): Promise<FetchOutcome> {
    const contentType = response.headers.get("content-type") ?? "";
    if (!/^\s*text\/html\s*(;|$)/iu.test(contentType)) {
      await response.body?.cancel();
      return { kind: "persistent", reason: "not_html" };
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > this.config.maxBytes) {
      await response.body?.cancel();
      return { kind: "persistent", reason: "too_large" };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > this.config.maxBytes) {
          await reader.cancel();
          return { kind: "persistent", reason: "too_large" };
        }
        chunks.push(value);
      }
    }
    const html = new TextDecoder("utf-8").decode(Buffer.concat(chunks));
    return { kind: "ok", finalUrl, html };
  }

  /** Scheme, allow-list and resolved-address checks for one hop. */
  private async validate(url: URL): Promise<PersistentFetchReason | null> {
    const host = stripBrackets(url.hostname).toLowerCase();
    const localHttp =
      this.config.allowLocalHttp &&
      url.protocol === "http:" &&
      host === LOCAL_HTTP_HOST;
    if (url.protocol !== "https:" && !localHttp) return "host_not_allowed";
    if (!isHostAllowed(host, this.config.allowedHosts)) {
      return "host_not_allowed";
    }
    if (localHttp) return null;
    if (isIP(host) !== 0) {
      return isPrivateAddress(host) ? "host_not_allowed" : null;
    }
    const addresses = await this.lookup(host);
    if (
      addresses.length === 0 ||
      addresses.some(({ address }) => isPrivateAddress(address))
    ) {
      return "host_not_allowed";
    }
    return null;
  }

  /** Resolves a hostname for the connection, refusing private addresses. */
  private async resolveSafe(
    hostname: string,
  ): Promise<{ address: string; family: number }[]> {
    const addresses = await this.lookup(hostname);
    if (
      addresses.length === 0 ||
      addresses.some(({ address }) => isPrivateAddress(address))
    ) {
      throw new Error(`Blocked private address for ${hostname}`);
    }
    return addresses;
  }
}
