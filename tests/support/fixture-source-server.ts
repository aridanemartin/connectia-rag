/**
 * Serves the recorded Source pages (fixtures/sources/<key>.html) over local
 * HTTP at http://127.0.0.1:<port>/<key>, so tests never touch the real web.
 */

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FixtureSourceServer } from "./fixture-source-server.types.js";

const SOURCES_DIR = fileURLToPath(
  new URL("../../fixtures/sources", import.meta.url),
);

export async function startFixtureSourceServer(): Promise<FixtureSourceServer> {
  const server = createServer(async (request, response) => {
    const key = decodeURIComponent(
      (request.url ?? "/").split("?")[0] ?? "/",
    ).slice(1);
    if (!/^[a-z0-9-]+$/.test(key)) {
      response.writeHead(404).end();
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
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
