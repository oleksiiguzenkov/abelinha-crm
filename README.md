# Abelinha CRM

Private CRM for the Abelinha Feliz cake kitchen (abelinhafeliz.pt): Telegram, WhatsApp and Instagram chats in one place, AI-proposed orders, prices from store receipts, shopping lists, slice sales, monthly analytics. One owner account, Ukrainian interface, Europe/Lisbon time.

## Run locally

```bash
bash scripts/n22.sh npm ci
cp .env.example .env          # fill the values (see below)
bash scripts/n22.sh npm run setup-account
bash scripts/n22.sh npm run dev       # web on http://localhost:3000
bash scripts/n22.sh npm run worker    # chats, reminders, backups
```

## Tests

```bash
bash scripts/n22.sh npm test                                   # type-check + unit/HTTP tests
bash scripts/n22.sh npx playwright test --reporter=line        # browser tests (fake channels and AI)
```

The browser tests start the web process with `NODE_ENV=test ABELINHA_FAKES=1` (fake Telegram/WhatsApp/Instagram adapters and a deterministic fake AI) on a throwaway data dir under `.tmp/`. Fakes are refused in any other mode.

## Environment

| Variable | Required | Notes |
|---|---|---|
| `PUBLIC_ORIGIN` | yes | `https://crm.abelinhafeliz.pt` (https in production) |
| `APP_SECRET_KEY`, `SESSION_SECRET` | yes | 32+ random chars each, different; the app refuses placeholders |
| `ANTHROPIC_API_KEY` | yes | AI proposals, replies, receipts, recipe import |
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | yes | from my.telegram.org |
| `STT_API_KEY` | yes | speech-to-text for voice replies (Groq Whisper by default; `STT_BASE_URL`, `STT_MODEL` to change) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | yes | web push (`npx web-push generate-vapid-keys`) |
| `INSTAGRAM_APP_SECRET`, `INSTAGRAM_VERIFY_TOKEN` | for Instagram | Meta app secret (webhook signature) and the verify token you choose |
| `TRUSTED_PROXIES` | behind a proxy | exact proxy IPs whose `X-Forwarded-For` is honoured |
| `BACKUP_TARGET` | recommended | `user@host:dir` for the nightly encrypted off-site copy (Hetzner Storage Box, SFTP port 23) |
| `DATA_DIR`, `PORT`, `HOST` | no | defaults `data`, `3000`, `0.0.0.0` |

## Layout

- `src/web` — Fastify server, server-rendered pages, auth, security headers.
- `src/domain` — orders, bakes, pricing, recipes, receipts, shopping, analytics, privacy.
- `src/channels` — Telegram (MTProto user session), WhatsApp (linked device), Instagram (Meta Graph API) adapters behind one registry.
- `src/jobs`, `src/worker.ts` — reminders, weight push, retention, backups, Lidl price sync.
- `public` — CSS, client script (progressive enhancement), service worker, icons.

Deployment and the privacy record: see [OPERATOR.md](OPERATOR.md).
