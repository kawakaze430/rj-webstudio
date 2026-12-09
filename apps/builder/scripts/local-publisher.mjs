import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import express from "express";

const directory = resolve(
  process.env.DEPLOYMENT_LOCAL_DIR ?? ".webstudio/deployments"
);
const app = express();
app.disable("x-powered-by");
app.use(async (request, response, next) => {
  let hosts;
  try {
    hosts = JSON.parse(
      await readFile(resolve(directory, "hosts.json"), "utf8")
    );
  } catch (error) {
    if (error.code === "ENOENT") {
      response.sendStatus(404);
      return;
    }
    next(error);
    return;
  }
  const host = request.get("host")?.toLowerCase();
  const key = Object.hasOwn(hosts, host ?? "") ? host : request.hostname;
  const buildId = Object.hasOwn(hosts, key) ? hosts[key] : undefined;
  if (typeof buildId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(buildId)) {
    response.sendStatus(404);
    return;
  }
  response.set("X-Content-Type-Options", "nosniff");
  express.static(resolve(directory, buildId, "dist/client"), {
    dotfiles: "deny",
  })(request, response, next);
});
app.listen(
  Number(process.env.PUBLISHER_PORT ?? 8787),
  process.env.PUBLISHER_BIND ?? "127.0.0.1"
);
