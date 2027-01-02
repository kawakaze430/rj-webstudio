import { json, type LoaderFunctionArgs } from "@remix-run/server-runtime";
import { loadWorkspacesForDashboard } from "~/dashboard/workspace/loader.server";
import { isDowngradedForMember } from "~/dashboard/workspace/utils";
import { createContext } from "~/shared/context.server";
import { findAuthenticatedUser } from "./auth.server";
import { canOpenR05 } from "./r05-access";
import { mapAuthorizationRelationToRoles } from "./r05-auth-composition.server";
import { availableR05Features } from "./r05-modules.server";

export const resolveR05Session = async (request: Request) => {
  const url = new URL(request.url);
  if (url.searchParams.getAll("workspaceId").length > 1) {
    return null;
  }
  const user = await findAuthenticatedUser(request);
  if (!user) {
    return null;
  }
  const context = await createContext(request);
  if (context.authorization.type !== "user") {
    return null;
  }
  const result = await loadWorkspacesForDashboard(user.id, url, context);
  if (
    result.type !== "ok" ||
    !result.currentWorkspaceId ||
    isDowngradedForMember(result.currentWorkspace)
  ) {
    return null;
  }
  return {
    actorId: user.id,
    tenantId: result.currentWorkspaceId,
    roles: mapAuthorizationRelationToRoles(result.role),
    relation: result.role,
  };
};

export const loadR05Dashboard = async ({ request }: LoaderFunctionArgs) => {
  const session = await resolveR05Session(request);
  const headers = { "Cache-Control": "private, no-store" };
  if (!session || !canOpenR05(session.relation, session.tenantId, false)) {
    throw new Response("Workspace access required", { status: 403, headers });
  }
  return json(
    { workspaceId: session.tenantId, available: availableR05Features },
    { headers }
  );
};
