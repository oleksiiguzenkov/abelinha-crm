#!/usr/bin/env bash
# Starts the web process in fakes mode on a fresh data dir (Playwright webServer).
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf .tmp/e2e
mkdir -p .tmp/e2e
export NODE_ENV=test ABELINHA_FAKES=1 PORT=3999 HOST=127.0.0.1 DATA_DIR="$PWD/.tmp/e2e" PUBLIC_ORIGIN=http://localhost:3999
export APP_SECRET_KEY=k3J9xQ2mV7pL5sT8wZ1nB4cF6hD0gR3yU9eA2iO5 SESSION_SECRET=s8Fq2Lw9Zx4Cv7Bn1Mk5Hj3Gd6Sa0Pp2Oi8Uy4Tr
export OPENAI_API_KEY=sk-proj-test-0123456789abcdefghij TELEGRAM_API_ID=2871043 TELEGRAM_API_HASH=a1b2c3d4e5f60718293a4b5c6d7e8f90
export VAPID_PUBLIC_KEY=BOr8x0Vf4c3s2bN9q7m6k5j4h3g2f1e0d9c8b7a6Z5Y4X3W2V1U0T9S8R7Q6P5O4N3M2L1K0J9I8H7G6F5E4D3C2B1
export VAPID_PRIVATE_KEY=p7r6i5v4a3t2e1k0e9y8x7w6v5u4 VAPID_SUBJECT=mailto:owner@abelinhafeliz.pt
export INSTAGRAM_APP_SECRET=igsecret_0123456789abcdef INSTAGRAM_VERIFY_TOKEN=igverify_0123456789
# Абелинья's voice: the fake ElevenLabs server in fakes mode (never the internet)
export ELEVENLABS_API_KEY=sk_e2e_0123456789abcdef0123456789abcdef
exec bash scripts/n22.sh node --import tsx src/main.ts
