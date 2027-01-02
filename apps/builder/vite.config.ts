import { r05Endpoints, r05RouteFile } from "./app/r05-endpoints";
import { resolve } from "node:path";
import { defineConfig, loadEnv } from "vite";
import { vitePlugin as remix } from "@remix-run/dev";
import { vercelPreset } from "@vercel/remix/vite";
import pc from "picocolors";

import { builderDevCors } from "./dev/cors";
import { readFileSync } from "node:fs";

const conditions = ["webstudio"];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, "");
  const multiplayerRelayProxyTarget =
    process.env.COLLAB_RELAY_PROXY_TARGET ??
    env.COLLAB_RELAY_PROXY_TARGET ??
    "http://127.0.0.1:1999";

  return {
    plugins: [
      {
        name: "prisma-native-runtime",
        enforce: "pre",
        apply: "build",
        resolveId(source, importer, options) {
          // Preserve the TypeScript workspace wrapper. Only the generated
          // Node runtime must stay outside the server bundle.
          if (
            options.ssr &&
            source === "./__generated__" &&
            importer?.endsWith("/prisma-client/src/prisma.ts")
          ) {
            return {
              id: "@webstudio-is/prisma-client/generated",
              external: true,
            };
          }
        },
      },
      remix({
        // Only the catalogued resource modules are served through the
        // transactional /api/v2/* dispatcher. Other routes keep precedence.
        ignoredRouteFiles: r05Endpoints.flatMap(({ endpoint, roadmapAlias }) =>
          [endpoint, roadmapAlias].map((path) => `**/${r05RouteFile(path)}`)
        ),
        presets: process.env.VERCEL ? [vercelPreset()] : [],
        future: {
          v3_lazyRouteDiscovery: false,
          v3_relativeSplatPath: false,
          v3_singleFetch: false,
          v3_fetcherPersist: false,
          v3_throwAbortReason: false,
        },
      }),
      {
        name: "request-timing-logger",
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            // Some dev proxies can forward HTTP/2 pseudo-headers such as
            // ":method". Remix converts Node headers to Fetch Headers, where
            // those names are invalid and crash before the request reaches app
            // code. Vite still needs a normal req.url, so preserve ":path"
            // before removing the pseudo-headers.
            if (req.url === undefined) {
              const path = req.headers[":path"];
              if (typeof path === "string") {
                req.url = path;
              }
            }
            for (const header of Object.keys(req.headers)) {
              if (header.startsWith(":")) {
                delete req.headers[header];
              }
            }
            // Pre-bundled dep chunks must never be served from a stale browser
            // cache. Vite uses ?v= to bust the cache, but some browsers (or
            // service workers) still serve cached chunks with old hashes,
            // causing duplicate-React errors during hydration. no-store removes
            // the files from the browser cache entirely.
            if (req.url?.includes("/node_modules/.vite/deps/")) {
              res.setHeader("Cache-Control", "no-store");
            }
            const start = Date.now();
            res.on("finish", () => {
              const duration = Date.now() - start;
              if (
                !(
                  req.url?.startsWith("/@") ||
                  req.url?.startsWith("/app") ||
                  req.url?.includes("/node_modules")
                )
              ) {
                console.info(
                  `[${req.method}] ${req.url} - ${duration}ms : ${pc.dim(req.headers.host)}`
                );
              }
            });
            next();
          });
        },
      },
    ],
    resolve: {
      conditions: [...conditions, "browser", "development|production"],
      alias: [
        {
          find: "@webstudio-is/prisma-client",
          replacement: resolve(
            __dirname,
            "../../packages/prisma-client/src/prisma.ts"
          ),
        },
        {
          find: "~",
          replacement: resolve("app"),
        },

        // before 2,899.74 kB, after 2,145.98 kB
        {
          find: "@supabase/node-fetch",
          replacement: resolve("./app/shared/empty.ts"),
        },

        // rolldown resolves tslib to its CJS build (our resolve.conditions
        // omit "module") and the generated interop leaves `default`
        // undefined, crashing the server bundle at boot. Point it at the
        // ESM build instead.
        {
          find: /^tslib$/,
          replacement: "tslib/tslib.es6.mjs",
        },
      ],
    },
    ssr: {
      resolve: {
        conditions: [...conditions, "node", "development|production"],
      },
    },
    define: {
      "process.env.NODE_ENV": JSON.stringify(mode),
    },
    build: {
      commonjsOptions: {
        // Prisma emits CommonJS outside node_modules in this workspace.
        include: [/node_modules/, /prisma-client[/\\]src[/\\]__generated__/],
        esmExternals: true,
      },
    },
    server: {
      host: env.HOST ?? "localhost",
      port: Number(env.PORT ?? 5173),
      proxy: {
        "/collab-relay": {
          target: multiplayerRelayProxyTarget,
          ws: true,
        },
      },
      https:
        env.BUILDER_TLS_KEY && env.BUILDER_TLS_CERT
          ? {
              key: readFileSync(env.BUILDER_TLS_KEY),
              cert: readFileSync(env.BUILDER_TLS_CERT),
            }
          : undefined,
      cors: builderDevCors as never,
    },
    envPrefix: ["GITHUB_", "PUBLIC_"],
  };
});
