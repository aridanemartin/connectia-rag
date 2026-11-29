/**
 * Serves the recorded Source pages (fixtures/sources/<key>.html) over local
 * HTTP at http://127.0.0.1:<port>/<key>, so tests never touch the real web.
 * `setResponse` replaces a key's response (e.g. a 404, 500 or changed page).
 */

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  FixtureResponseOverride,
  FixtureSourceServer,
} from "./fixture-source-server.types.js";

const SOURCES_DIR = fileURLToPath(
  new URL("../../fixtures/sources", import.meta.url),
);

export async function startFixtureSourceServer(): Promise<FixtureSourceServer> {
  const overrides = new Map<string, FixtureResponseOverride>();
  const server = createServer(async (request, response) => {
    const key = decodeURIComponent(
      (request.url ?? "/").split("?")[0] ?? "/",
    ).slice(1);
    if (!/^[a-z0-9-]+$/.test(key)) {
      response.writeHead(404).end();
      return;
    }
    const override = overrides.get(key);
    if (override) {
      response.writeHead(override.status, {
        "content-type": "text/html; charset=utf-8",
      });
      response.end(override.body ?? "");
      return;
    }
    try {
      const html = await readFile(join(SOURCES_DIR, `${key}.html`));
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    urlFor: (key) => `${baseUrl}/${key}`,
    setResponse: (key, override) => {
      if (override) {
        overrides.set(key, override);
      } else {
        overrides.delete(key);
      }
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
