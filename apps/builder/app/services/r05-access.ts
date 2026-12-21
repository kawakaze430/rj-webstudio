export const canOpenR05 = (
  role: string,
  workspaceId: string | undefined,
  suspended: boolean
) =>
  Boolean(workspaceId) &&
  !suspended &&
  ["own", "administrators", "editors", "builders"].includes(role);

export const workspaceUrl = (path: string, workspaceId: string) => {
  const [base, query] = path.split("?");
  const params = new URLSearchParams(query);
  params.set("workspaceId", workspaceId);
  return `${base}?${params}`;
};
