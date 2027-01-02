import { expect } from "@playwright/test";
import { loginWithSecret } from "../flows/dashboard";
import { dashboardUrl, test } from "../test";

test("R05-F02 persists edits across navigation", async ({ page }) => {
  await loginWithSecret({ page, email: "r05-f02@webstudio.test" });
  const button = (name: string) => page.getByRole("button", { name });
  await page.goto(`${dashboardUrl}/dashboard`);
  await page.getByRole("link", { name: "R05 workspace" }).click();
  await page.getByRole("link", { name: "Open Batch 1 Workspace" }).click();
  await button("R05-F02").click();
  await button("Create Record (POST)").click();
  await expect(page.getByText("Created R05-F02 record.")).toBeVisible();
  const row = page.getByRole("listitem").filter({ has: button("Edit (PUT)") });
  await expect(row).toHaveCount(1);
  const id = await row.locator("code").first().innerText();
  await button("Edit (PUT)").click();
  await button("Save Update (PUT)").click();
  await expect(row.getByText("v2", { exact: true })).toBeVisible();
  await page.reload();
  await button("R05-F02").click();
  await expect(row).toContainText(id);
  await expect(row.getByText("v2", { exact: true })).toBeVisible();
  await button("Delete").click();
  await expect(page.getByText(`Soft-deleted record ${id}.`)).toBeVisible();
  await expect(row).toHaveCount(0);
});
