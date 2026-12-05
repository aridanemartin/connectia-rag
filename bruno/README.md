# ConnectIA — Bruno collection

Full collection of calls against the Connectia RAG API (Express, port 3000).

## How to use

1. Open [Bruno](https://www.usebruno.com/) → **Open Collection** → select this folder (`bruno/`).
2. Activate the **Local** environment.
3. `{{baseUrl}}` defaults to `http://localhost:3000`.
4. Set `{{authToken}}` to `TEACHER_AUTH_TOKEN`, `{{guestToken}}` to `GUEST_AUTH_TOKEN` and `{{adminToken}}` to the independent `ADMIN_AUTH_TOKEN` from `.env`. All three need at least 32 characters and must be different. The consumer token sets the maximum audience: the guest token asking with `"audience": "teacher"` gets `403 AUDIENCE_NOT_ALLOWED` (see *Questions › 03*).
5. `/api/v1/admin` exists only when `ADMIN_AUTH_TOKEN` is configured; otherwise every admin URL returns 404. `AUTH_DISABLED=true` never disables admin authentication. Consumer tokens are not accepted there.
6. After changing source URLs, titles, or audiences, use a new `sourceId` from the actual registration response instead of assuming IDs are stable across environments.

## Working with Sources

- **Seed** runs one POST per real institutional Google Site or Google Doc. Run each request once to register the eight Sources for `2026-2027`; repeated registration of the same normalized URL is a harmless reviewable 409 in development rather than a required operation.
- **Sources** lists, creates, inspects, updates, deletes, and checks Sources. A URL change triggers a new Comprobación only when its normalized `fetchUrl` changes; audience-only changes apply immediately without re-indexing.
- **Check now** waits synchronously for the current Comprobación result. Use it after registration or after editing an institutional Source.
- **Versions** lists each Source's Versions, inspects chunks, compares a candidate with ACTIVE, activates, archives, or previews it.

## Copying IDs

1. Run `GET /api/v1/admin/sources` after creating Sources and copy `id` into `{{sourceId}}`.
2. Run `GET /api/v1/admin/sources/:sourceId/versions` and copy `versionId` into `{{versionId}}`.
3. Use that Version's chunks and diff before approving it with **Activate Version**, or answer through **Preview Version** without changing state.

Keep `{{sourceId}}` and `{{versionId}}` as environment overrides where needed; they are named placeholders, not persistent fixture IDs.

## Other folders

- **Questions** demonstrates real institutional questions with explicit `audience` (`guest` or `teacher`). Omitting audience defaults to `guest`.
- **Health** checks liveness and readiness without bearer authentication.
- **Tools** documents OpenAPI, Swagger UI, and optional internal metrics.
