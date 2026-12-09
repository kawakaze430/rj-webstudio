#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
root="$PWD"
node scripts/setup-local-env.mjs
set -a
source .env
set +a

export DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:${PGPORT:-54325}/rj_webstudio"
export DIRECT_URL="$DATABASE_URL"
export POSTGREST_URL="http://127.0.0.1:${POSTGREST_PORT:-54326}"
export DEV_LOGIN=true FEATURE_FLAGS='*'
export DEPLOYMENT_BUILDER_ORIGIN="http://localhost:${PORT:-5173}"
export DEPLOYMENT_LOCAL_DIR="$root/.webstudio/deployments"
export S3_ENDPOINT="http://127.0.0.1:${S3_PORT:-9000}" S3_REGION=us-east-1

docker compose -f docker-compose.local.yml up -d --wait db storage
docker compose -f docker-compose.local.yml run --rm --no-deps storage-init
pnpm --filter @webstudio-is/prisma-client generate
pnpm --filter @webstudio-is/prisma-client migrations migrate
docker compose -f docker-compose.local.yml up -d --no-deps postgrest
pnpm --filter webstudio build

node apps/builder/scripts/local-publisher.mjs &
publisher=$!
trap 'kill "$publisher" 2>/dev/null || true' EXIT
pnpm --filter @webstudio-is/builder dev
