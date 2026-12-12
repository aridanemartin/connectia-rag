# IsardVDI GPU Deployment Guide

How the RAG runs on the provisional IsardVDI desktop with an NVIDIA L40S.
For a generic Ubuntu host without a GPU, see [ubuntu-server.md](ubuntu-server.md).
For students, [the server presentation](../presentations/servidor-gpu.html)
explains every concept involved, from SSH and DNS to Docker and the GPU.

## The host

| Item | Value |
|---|---|
| OS | Ubuntu 26.04 (resolute) |
| GPU | NVIDIA L40S, 46 GB VRAM, driver 595.112 (`*-595-server-open`) |
| CPU / RAM / disk | 32 vCPU / 15 GiB / ~78 GB free |
| Public URL | `https://95729e86-5ee4-49d1-90c9.943d52c5059d.sites.escritorios.ieselrincon.es/rag/` |
| SSH | `ssh 95729e86-5ee4-49d1-90c9-943d52c5059d@sites.escritorios.ieselrincon.es -p 443` |
| Checkout | `/opt/connectia-rag` (branch `main`) |

Only the hostname with a **dot** before `943d52c5059d` reaches the VM; the
variant with a dash resolves too, but the Isard proxy answers `502`.

### What the Isard proxy does

- It forwards only ports **80 and 443** of the VM, on that single hostname.
- HTTPS is **SNI passthrough**: the proxy does not terminate TLS, so Caddy in
  the VM obtains and renews the Let's Encrypt certificate itself (HTTP-01 on
  port 80 works through the proxy).
- The hostname will later be shared with the Connectia frontend and backend.
  That is why the RAG lives under `/rag` (`RAG_PATH_PREFIX=/rag`): Caddy strips
  the prefix, so the API keeps its own routes (`/rag/health/ready` →
  `/health/ready`).

## 1. Install Docker and the NVIDIA Container Toolkit

The NVIDIA driver comes with the image. Docker comes from Docker's apt
repository; the toolkit from NVIDIA's.

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list

curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
sudo usermod -aG docker "$USER"   # log in again afterwards
```

Check that containers see the GPU:

```bash
docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L
```

### Keep the driver pinned

unattended-upgrades can replace the driver's user-space libraries while the
old kernel module stays loaded. Containers then fail with
`nvml error: driver/library version mismatch` and Ollama silently falls back
to the CPU. The driver packages are therefore held:

```bash
sudo apt-mark hold $(dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' \
  | awk '$1=="ii" && $2 ~ /595-server/ {print $2}')
```

To upgrade the driver on purpose: `apt-mark unhold` those packages, upgrade,
and reboot (or, when nothing uses the GPU, reload the module with
`sudo modprobe -r nvidia_uvm nvidia_drm nvidia_modeset nvidia && sudo modprobe nvidia nvidia_uvm`).

## 2. Clone and configure

```bash
sudo mkdir -p /opt/connectia-rag && sudo chown "$USER": /opt/connectia-rag
git clone https://github.com/aridanemartin/connectia-rag.git /opt/connectia-rag
cd /opt/connectia-rag
cp .env.example .env && chmod 600 .env
```

Set at least these values in `.env`:

```dotenv
GUEST_AUTH_TOKEN=<openssl rand -base64 48>
TEACHER_AUTH_TOKEN=<openssl rand -base64 48>
ADMIN_AUTH_TOKEN=<openssl rand -base64 48>
SITE_ADDRESS=95729e86-5ee4-49d1-90c9.943d52c5059d.sites.escritorios.ieselrincon.es
RAG_PATH_PREFIX=/rag
```

The three tokens must be different. Only the guest token goes to the student
teams; the teacher and admin tokens stay with the teaching staff (see
[ADR 0002](../adr/0002-el-token-de-consumidor-fija-la-audiencia-maxima.md)).

`MAX_ACTIVE_GENERATIONS` does not need to be set: `compose.gpu.yaml` fixes it
to 4.

## 3. Start the stack with the GPU override

```bash
docker compose -f compose.yaml -f compose.gpu.yaml up -d --build
```

[`compose.gpu.yaml`](../../compose.gpu.yaml) gives Ollama the GPU and sizes
concurrency for the L40S:

| Setting | Value | Why |
|---|---|---|
| `OLLAMA_NUM_PARALLEL` | 4 | Four generations share the loaded `gemma3:12b`; each slot adds KV cache, which fits easily in 46 GB. |
| `MAX_ACTIVE_GENERATIONS` (API) | 4 | Equal to the Ollama slots, so extra requests wait in the API queue (`MAX_QUEUED_GENERATIONS`) instead of inside Ollama. |
| `OLLAMA_MAX_LOADED_MODELS` | 2 | The chat and the embedding model stay loaded together. |
| `OLLAMA_KEEP_ALIVE` | -1 | Models never unload. A cold load of `gemma3:12b` takes ~22 s on this host. |

The first start downloads both models (~9 GB) through `model-init`, which
then loads them into VRAM so the first question is not a cold load.

Generation has its own deadline, `GENERATION_TIMEOUT_MS` (default 60 s): with
4 parallel slots an answer takes 4–11 s, and a cold load ~22 s, both above the
10 s `DEPENDENCY_TIMEOUT_MS` that bounds health probes and embeddings.

## 4. Verify

```bash
BASE=https://95729e86-5ee4-49d1-90c9.943d52c5059d.sites.escritorios.ieselrincon.es/rag

curl -fsS "$BASE/health/live"
curl -fsS "$BASE/health/ready"

# Both models must run 100% on the GPU after the first question
docker compose exec ollama ollama ps
nvidia-smi
```

An authenticated question, as a student team's backend would send it:

```bash
curl -fsS "$BASE/api/v1/questions" \
  -H "Authorization: Bearer $GUEST_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"question":"¿Cuándo es la matrícula?","audience":"guest"}'
```

The same request with `"audience":"teacher"` and the guest token returns
`403 AUDIENCE_NOT_ALLOWED`.

Remember the prefix in every client: Bruno's `baseUrl` is
`$BASE`, not the bare hostname. Swagger UI is public (no token needed to
open it) at `$BASE/docs/` and sends its requests under `/rag` too; students
press **Authorize** and paste the guest token to try `POST /api/v1/questions`.

## 5. Update

```bash
cd /opt/connectia-rag
./scripts/deploy.sh
```

`scripts/deploy.sh` fast-forwards to `origin/main`, builds the candidate
images, runs the generation release gate (`npm run eval:gate`, ADR 0004) from
the candidate's `gate` image against the production chat model, checks that
the gate wrote `reports/evaluations/<date>-<sha7>-gate.json` for exactly the
commit being deployed, and only then runs `up -d`. If the gate fails nothing is
replaced: the previous version keeps serving and the report (`.json` and `.md`)
says which questions fell below 2 of 3.

The gate shares Ollama with the live API: it never unloads the production
model, but loads the judge for a few minutes. One-time setup on the host:

```bash
# The judge of dictamen B (~9 GB); the gate refuses to start without it
docker compose -f compose.yaml -f compose.gpu.yaml exec ollama ollama pull phi4:14b
# The gate container (user node, uid 1000) writes its reports here
mkdir -p reports/evaluations
```

Always pass both `-f` files; a plain `docker compose up -d` restarts Ollama
without the GPU. Never run the gate after `up -d`: it must judge the candidate
before it serves traffic.

## Data and backups: accepted risk

There are **no automated backups** on this host. All state lives in named
Docker volumes: `api_data` (SQLite: Sources, Versions, diagnostics),
`qdrant_data` (vectors), `ollama_models` (downloadable again) and
`caddy_data` (TLS certificates).

Volumes survive `docker compose down`, `up --build`, container recreation and
VM reboots. They are lost with:

- `docker compose down -v` or `docker volume prune`/`rm`;
- deleting or recreating the IsardVDI desktop (it is provisional);
- a disk failure on the Isard host.

The risk is accepted because the content is not unique: every Source is a
Google Docs/Sites URL, so after a loss the admin re-registers the Sources and
the RAG indexes them again. What would be lost is history (Versions, their
lifecycle, diagnostics). Before deleting the desktop, or if that history starts
to matter, follow [backup-restore.md](backup-restore.md).

## Not done yet

- The Connectia frontend and backend will join this host. A single edge Caddy
  will then route `/` → frontend, `/api` → backend, `/rag` → this API, and the
  RAG's own Caddy will stop publishing ports 80/443.
- The admin API is public behind `ADMIN_AUTH_TOKEN` only (no IP allowlist).
