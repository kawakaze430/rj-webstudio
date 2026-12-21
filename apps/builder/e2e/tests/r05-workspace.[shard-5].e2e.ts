import { expect } from "@playwright/test";
import { loginWithSecret } from "../flows/dashboard";
import { dashboardUrl, test } from "../test";

test("R05 preserves workspace context and filters the catalog", async ({ page }) => {
  await loginWithSecret({ page, email: "r05-navigation@webstudio.test" });
  await page.goto(`${dashboardUrl}/dashboard`);
  await page.getByRole("link", { name: "R05 workspace" }).click();
  const search = page.getByRole("searchbox", { name: "Filter features" });
  await search.fill("missing-feature");
  await expect(page.getByText(/No matching features/)).toBeVisible();
  await search.fill("F01");
  const batch = page.getByRole("link", { name: "Open Batch 1 Workspace" });
  const url = await batch.getAttribute("href");
  expect(url).toContain("workspaceId=");
  await batch.click();
  await expect(page.getByRole("button", { name: /R05-F01/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: "R05 Hub" })).toHaveAttribute(
    "href",
    /workspaceId=/
  );
  const oldUrl = page.url();
  await page.context().clearCookies();
  await page.goto(oldUrl);
  await expect(page.getByRole("button", { name: /R05-F01/ })).toHaveCount(0);
});
