import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { r05Endpoints, r05RouteFile } from "../r05-endpoints";

type Resource = {
  loader: (args: LoaderFunctionArgs) => Promise<Response>;
  action: (args: ActionFunctionArgs) => Promise<Response>;
};

// Vite only imports features present in this build. Resolve both spellings
// to the same handler and never construct an import from user input.
const modules = import.meta.glob<Resource>("../routes/api.v2.*.ts");

export const resources = r05Endpoints.map(({ endpoint, roadmapAlias }, i) => ({
  id: `R05-F${String(i + 1).padStart(2, "0")}`,
  batch: Math.floor(i / 5) + 1,
  endpoint,
  roadmapAlias,
  load: modules[`../routes/${r05RouteFile(endpoint)}`],
}));

export const availableR05Features = resources
  .filter((resource) => typeof resource.load === "function")
  .map((resource) => resource.id);
