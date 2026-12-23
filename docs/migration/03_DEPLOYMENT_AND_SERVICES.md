# 03 — Deployment and Services

> **Render is not used. Backend = Hostinger KVM 8** (`infrastructure/kvm/README.md`). This is a dated snapshot
> (2026-09-12): any Render detail below is history, not an instruction. The owner deletes the Render account
> (no dependency, no data). Schemas are managed with committed migrations (`prisma migrate deploy`); any
> `prisma db push` instruction below is obsolete.

Live checks in this document were run on **2026-09-12** from the old Mac.
Anything that could not be proven from repository evidence or a live request is
marked **NOT CONFIRMED** rather than guessed.

## Frontend

| | |
|---|---|
| Provider | **Vercel** |
| Live URL | **https://umrahconnect.io** |
| Live check (2026-09-12) | **HTTP 200 — up** |
| Deploys from | `main`, automatically on push |
| Project name in Vercel | **NOT CONFIRMED** — no `vercel.json` in the repo; the project is configured in the Vercel dashboard |
| Evidence | `README.md`, `docs/HANDOFF.md`, live request |

## Backend

The API runs on the Hostinger KVM (`infrastructure/kvm/README.md`).

## Domain

| Host | State |
|---|---|
| `umrahconnect.io` | Live, HTTP 200 (Vercel) |
| `www.umrahconnect.io` | **No DNS record** — HTTP 000. Long-standing known gap; needs a CNAME added in the domain settings (human/DNS access). |
| Registrar / DNS provider | **NOT CONFIRMED** — not discoverable from the repository |

## Database

| | |
|---|---|
| Engine | PostgreSQL |
| Local version | 15 |
| ORM | Prisma 5.22, **13-schema multiSchema** |
| Migration mechanism | **`prisma db push`** — there is deliberately **no** migrations directory |
| Production instance | PostgreSQL 16 on the Hostinger KVM, starting empty (`infrastructure/kvm/README.md`) |
| Local requirement | Yes — a local PostgreSQL 15 is required for development |

## Integrations

Two things are true at once and it matters: the **root `.env.example` is an
aspirational superset** listing many providers, while only a subset is actually
referenced by code today. Verified by grepping `platform/api/src`.

### Wired in code

| Service | Purpose | Variables | Credentials needed? | State |
|---|---|---|---|---|
| **Local disk storage** | Visa documents, media | `STORAGE_DRIVER=local` | No | **Active default.** Ephemeral — wiped on every deploy. |
| **AWS S3** | Durable object storage | `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | **Yes — human** | Driver selectable; SDK not yet enabled. Reports missing keys and answers 503 rather than failing silently. |
| **Cloudinary** | Durable object storage (alternative) | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | **Yes — human** | As above |
| **Sandbox payments** | Full local gateway | `PAYMENT_PROVIDER=sandbox`, `SANDBOX_WEBHOOK_SECRET` | No | **Active default.** Complete gateway — intents, capture, declines, refunds, HMAC-signed webhooks. Moves no real money. |
| **Stripe** | Live/sandbox card payments | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **Yes — human** | Adapter present, SDK not enabled. Reports its own missing config; API returns 503 naming the exact variables. |
| **Kafka** | Event bus | `KAFKA_ENABLED`, `KAFKA_BROKERS`, `KAFKA_CLIENT_ID`, `KAFKA_GROUP_ID` | No | **Disabled** (`false`) |
| **Redis** | Cache/queue | `REDIS_URL` | No | Declared; not required locally |

### Declared in the root template but NOT wired in code

Present in `.env.example` as forward-looking placeholders only — no code reads
them today: SendGrid/SMTP, Twilio & 360dialog (WhatsApp/SMS), HyperPay,
Midtrans, Tabby, Tamara, AWS KMS, MinIO, Datadog, Sentry, OpenTelemetry, Wafeq
/ ZATCA, and the regulator APIs (Nusuk, SISKOPATUH, NAHCON).

**Regulator integrations must continue to be shown as PLANNED in the UI.** They
are not live, and a previous audit item (BP-04) specifically exists to keep the
product from overclaiming this. Do not change those labels.

## CI/CD

**There is none.** No `.github/` directory exists.

`.gitignore` previously contained `.github/workflows/` with the note “requires a
workflow-scoped token; re-add later”. That rule has been **removed** during this
migration: no workflow files existed (so nothing was hidden), the current `gh`
token *does* carry the `workflow` scope, and leaving the rule in place risked
silently dropping CI configuration on a future machine move.

Deployment on 2026-09-12 was: push to `main` → Vercel and Render auto-deploy. **Superseded:** CI now exists
(`.github/workflows/`), and the API is deployed to the KVM from reviewed commits with `infrastructure/kvm/scripts/deploy.sh`.

## Accounts

| | |
|---|---|
| GitHub | `sabilahmad77` — authenticated via `gh` (keyring), scopes `gist, read:org, repo, workflow` |
| Vercel | **NOT CONFIRMED** from the repository — sign in to the dashboard |

No passwords, tokens or secret values appear anywhere in this repository.
