import { execFile } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deployment } from "@webstudio-is/sdk";
import type { Client } from "@webstudio-is/postgrest/index.server";
import type { AppContext } from "@webstudio-is/trpc-interface/index.server";
import env from "~/env/env.server";

type DeploymentClient = AppContext["deployment"]["deploymentTrpc"];
const run = promisify(execFile);
const identifier = /^[a-zA-Z0-9_-]{1,128}$/;
const hostPattern = /^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?::[0-9]{1,5})?$/;

let queue = Promise.resolve();
const serialize = <T>(job: () => Promise<T>) => {
  const pending = queue.then(job);
  queue = pending.then(
    () => undefined,
    () => undefined
  );
  return pending;
};

const readHosts = async (
  directory: string
): Promise<Record<string, string>> => {
  try {
    return JSON.parse(await readFile(join(directory, "hosts.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
};

const writeHosts = async (directory: string, hosts: Record<string, string>) => {
  await writeFile(join(directory, "hosts.next"), JSON.stringify(hosts));
  await rename(join(directory, "hosts.next"), join(directory, "hosts.json"));
};

export const createLocalDeploymentClient = (db: Client): DeploymentClient => {
  const directory = resolve(
    env.DEPLOYMENT_LOCAL_DIR ?? ".webstudio/deployments"
  );
  const root = resolve("../..");
  const setStatus = async (
    id: string,
    publishStatus: "PUBLISHED" | "FAILED"
  ) => {
    const { error } = await db
      .from("Build")
      .update({ publishStatus })
      .eq("id", id);
    if (error) {
      throw new Error(error.message);
    }
  };

  return {
    publish: {
      mutate: ({ buildId, destination }) =>
        serialize(async () => {
          const origin = env.DEPLOYMENT_BUILDER_ORIGIN;
          const token = env.TRPC_SERVER_API_TOKEN;
          if (!origin || !token) {
            return {
              success: false,
              error:
                "Configure DEPLOYMENT_BUILDER_ORIGIN and TRPC_SERVER_API_TOKEN to enable local publishing.",
            };
          }
          if (!identifier.test(buildId)) {
            return { success: false, error: "Invalid local build ID." };
          }
          const { data, error } = await db
            .from("Build")
            .select("deployment")
            .eq("id", buildId)
            .maybeSingle();
          const config = deployment.safeParse(data?.deployment);
          if (
            error ||
            !config.success ||
            config.data.destination !== destination
          ) {
            return {
              success: false,
              error: "The local deployment build was not found.",
            };
          }
          let temporary: string | undefined;
          try {
            await mkdir(directory, { recursive: true });
            temporary = await mkdtemp(join(directory, ".building-"));
            await mkdir(join(temporary, ".config"));
            const dependencies = join(
              root,
              "fixtures/ssg-netlify-by-project-id/node_modules"
            );
            await symlink(dependencies, join(temporary, "node_modules"), "dir");
            const childEnv = {
              PATH: process.env.PATH,
              NODE_ENV: "production" as const,
              XDG_CONFIG_HOME: join(temporary, ".config"),
              NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
              NODE_OPTIONS: "--conditions=webstudio --max-old-space-size=6144",
              WEBSTUDIO_LOCAL_CLI_BOOTSTRAPPED: "1",
            };
            const templates =
              config.data.destination === "static"
                ? config.data.templates
                : ["ssg"];
            const options = {
              cwd: temporary,
              env: childEnv,
              timeout: 180_000,
              maxBuffer: 4 * 1024 * 1024,
            };
            await run(
              process.execPath,
              [
                join(root, "packages/cli/bin.js"),
                "build",
                "--buildId",
                buildId,
                "--origin",
                origin,
                "--template",
                ...templates,
              ],
              {
                ...options,
                env: { ...childEnv, WEBSTUDIO_BUILD_SERVICE_TOKEN: token },
              }
            );
            if (config.data.destination !== "static") {
              const vike = join(dependencies, ".bin/vike");
              await run(vike, ["build"], options);
              await run(vike, ["prerender"], options);
              await access(join(temporary, "dist/client/index.html"));
            }
            await rm(join(temporary, "node_modules"));
            await rename(temporary, join(directory, buildId));
            temporary = undefined;
            if (config.data.destination !== "static") {
              const hosts = await readHosts(directory);
              for (const domain of config.data.domains) {
                const host = domain.includes(".")
                  ? domain
                  : `${domain}.${env.PUBLISHER_HOST}`;
                if (!hostPattern.test(host)) {
                  throw new Error("Invalid published hostname");
                }
                hosts[host] = buildId;
              }
              await writeHosts(directory, hosts);
            }
            await setStatus(buildId, "PUBLISHED");
            return { success: true, logHandle: buildId };
          } catch {
            await setStatus(buildId, "FAILED").catch(() => undefined);
            return {
              success: false,
              error:
                "Local build failed. Check CLI dependencies, deployment storage, and Builder connectivity.",
            };
          } finally {
            if (temporary) {
              await rm(temporary, { recursive: true, force: true });
            }
          }
        }),
    },
    unpublish: {
      mutate: ({ domain }) =>
        serialize(async () => {
          await mkdir(directory, { recursive: true });
          const hosts = await readHosts(directory);
          delete hosts[domain];
          delete hosts[`${domain}.${env.PUBLISHER_HOST}`];
          await writeHosts(directory, hosts);
          return { success: true };
        }),
    },
    getPublishLog: {
      query: async ({ buildId, logHandle }) => {
        if (buildId !== logHandle || !identifier.test(buildId)) {
          return { availability: "unavailable" };
        }
        const { data } = await db
          .from("Build")
          .select("publishStatus,updatedAt")
          .eq("id", buildId)
          .maybeSingle();
        if (!data) {
          return { availability: "unavailable" };
        }
        if (data.publishStatus === "PENDING") {
          return { availability: "pending" };
        }
        return {
          availability: "available",
          outcome: data.publishStatus === "PUBLISHED" ? "succeeded" : "failed",
          logAvailability: "unavailable",
          completedAt: new Date(data.updatedAt).toISOString(),
        };
      },
    },
  };
};
