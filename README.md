# RJ Webstudio

RJ Webstudio is a self-hosted visual website Builder. It is based on the open
source work of Webstudio, Inc. and its contributors. [Upstream source](https://github.com/webstudio-is/webstudio)
Imported from upstream commit `0225c1dad6a41b855129963cebfa454656d21fd7`.

## Standalone setup

Install Docker with the Compose plugin and Node.js 22. Generate credentials
for this instance, then start the services.

```sh
node scripts/setup-local-env.mjs
docker compose -f docker-compose.local.yml up -d --build
```

Open `http://localhost:5173/login`. Use the secret generated as `AUTH_SECRET`
in your local `.env` and choose the **Local** plan for Builder features.
The stack binds its published ports to loopback. Change the binding only
behind an authenticated proxy or for a trusted development network.

PostgreSQL 16 holds Builder state. A one-shot Prisma migration service
initializes the schema before PostgREST starts. PostgREST uses a dedicated
database role and serves the Builder on the private Compose network. RustFS, an S3-compatible service,
stores assets in the bucket initialized from `S3_BUCKET`; Builder asset URLs
serve reads from S3 without a Cloudflare resizing service.

### Native Builder development

```sh
corepack enable
pnpm install --frozen-lockfile
bash scripts/dev-local.sh
```

The script starts the Compose dependencies, applies migrations, builds the
local CLI, then starts Vite and the publisher. Set `PORT=8002` before running
the script when the default Builder port is in use. Stop the dependency
containers with `docker compose -f docker-compose.local.yml down`.

### Publishing and domains

The local deployment adapter builds a published project with the workspace
CLI. Hosted publishes use the static site generator and are served by
hostname. With the default configuration the hostname is
`<project>.localhost:8787`. The Builder also supports wildcard
`*.localhost` for its canvas. A browser with loopback wildcard resolution can
open these addresses directly. For shell checks, pass the intended Host header
to the loopback service.

For a custom domain, keep the CNAME and domain ownership validation in place.
Configure Caddy to proxy approved hostnames to the publisher while preserving
the Host header. Enable on-demand TLS only with an `ask` endpoint that checks
the hostname against your verified domains. Set `PUBLISHER_HOST` to your
publishing base hostname. See [Local TLS](https/README.md) for LAN and
`NODE_EXTRA_CA_CERTS` setup.

Static exports are written to the deployment volume under the build ID.
Use the CLI directly when you need a source directory prepared for Docker.

```sh
node /path/to/rj-webstudio/packages/cli/local.js link
node /path/to/rj-webstudio/packages/cli/local.js sync
node /path/to/rj-webstudio/packages/cli/local.js build --template docker
```

### Email relay

Set `EMAIL_SERVICE_URL` in the Builder environment to a compatible service
exposing the `email.send` tRPC procedure. The Builder calls
`/trpc/email.send` with its service token. Run the relay with server-side SMTP
or Resend credentials and restrict which senders and recipients it can use.
Leave the variable unset if form email delivery is unnecessary. Static
publishes also need an external form endpoint for submissions.

## License

AGPL-3.0-or-later. See [LICENSE](LICENSE) and the notices in individual packages.
