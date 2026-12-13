# ConnectIA — Bruno collection

Collection for the Connectia RAG API, generated from the route registrations in
`src/api/` and the OpenAPI document. It covers **all 18 externally routed
operations** in the documented IsardVDI deployment (counting `/docs` and
`/docs/` separately), plus a local-only internal metrics request.

## Environments and credentials

| Environment | `baseUrl` | Purpose |
|---|---|---|
| `local` | `http://localhost:3000` | Local development and optional internal metrics |
| `isardvdi` | `https://95729e86-5ee4-49d1-90c9.943d52c5059d.sites.escritorios.ieselrincon.es/rag` | Public deployment; keep the `/rag` prefix |

Open the collection at `bruno/` in Bruno and activate the appropriate
environment. The committed `local.bru` and `isardvdi.bru` keep placeholders;
to run requests without editing them, create or fill the matching
`local.private.bru` / `isardvdi.private.bru` environment with the real
tokens. Those files are gitignored (`bruno/environments/*.private.bru`), so
secrets stay out of the repository. The variables to set are:

| Variable | Value |
|---|---|
| `authToken` | `TEACHER_AUTH_TOKEN`; permits questions as `guest` or `teacher` |
| `guestToken` | `GUEST_AUTH_TOKEN`; its maximum audience is `guest` |
| `adminToken` | Independent `ADMIN_AUTH_TOKEN`; consumer tokens are not valid for admin endpoints |

All tokens require at least 32 characters and must be different. The collection
contains placeholders only: **never commit real tokens or paste them into
`collection.bru`**.

`sourceId` and `versionId` are intentional placeholders too. Copy the IDs
returned by the target environment rather than assuming local and deployed IDs
match.

## Endpoint coverage

| Folder | Operations | Authentication |
|---|---|---|
| **Health** | `GET /health/live`, `GET /health/ready` | None |
| **Questions** | `POST /api/v1/questions` (answered, no coverage, and guest-as-teacher 403 scenarios) | Consumer bearer |
| **Tools** | `GET /openapi.json`, `GET /docs`, `GET /docs/` | None (public) |
| **Admin › Sources** | `POST/GET /api/v1/admin/sources`; `GET/PATCH/DELETE /api/v1/admin/sources/:sourceId`; `POST /api/v1/admin/sources/:sourceId/check`; `GET /api/v1/admin/sources/:sourceId/versions` | Admin bearer |
| **Admin › Versions** | `GET /api/v1/admin/versions/:versionId/chunks`, `GET /diff`, `POST /activate`, `POST /archive`, `POST /preview` | Admin bearer |

`/api/v1/admin` is exposed only when `ADMIN_AUTH_TOKEN` is configured. Without
it, admin URLs return `404`. `AUTH_DISABLED=true` does not disable admin
authentication.

### Deployment exception: internal metrics

**Tools › Internal metrics** calls `GET /internal/metrics`, which is mounted
only when `ENABLE_INTERNAL_METRICS=true`. The production `Caddyfile` blocks
`/internal/*` externally, so this operation is for local development only; the
IsardVDI proxy returns `403`. Keep it out of deployed smoke runs.

## Safe validation against the deployed service

From the collection root (`bruno/`), this runs **only** the two unauthenticated
health requests:

```bash
npx @usebruno/cli run Health --env isardvdi
```

Do **not** run the entire collection unattended against the deployment:

- question and preview requests consume model capacity;
- source checks and registrations can start indexing work;
- update/delete, activation and archive operations change deployed state;
- internal metrics is intentionally blocked by the reverse proxy.

For authenticated operations, select requests individually in the Bruno UI
after configuring the environment. Use a known Source/Version and understand
the side effects first.

## Working with Sources and Versions

- **Seed** contains one `POST` per real institutional Source. Run each only
  when registration is intended; a repeated normalized URL can produce `409`.
- **Check now** waits synchronously for the current source check result.
- After creating a Source, run **List Sources** and copy its actual `id` to
  `sourceId`.
- Run **List Source Versions** and copy the required `versionId`.
- Inspect chunks and diff before activation. Preview answers with a candidate
  without changing its lifecycle state.

## Contract notes

- Question requests accept an explicit `audience` of `guest` or `teacher`;
  omission defaults to `guest`.
- A guest token asking as teacher returns `403 AUDIENCE_NOT_ALLOWED`.
- The deployed reverse proxy removes `/rag` before forwarding requests, so all
  request paths in this collection must be appended to the environment's full
  base URL, including that prefix.
