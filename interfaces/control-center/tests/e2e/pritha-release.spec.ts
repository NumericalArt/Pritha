import { expect, test } from "@playwright/test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

test("source Control Center shows notes, downloads the tagged ZIP and can revisit a reminder", async ({ page }) => {
  const directory = path.join(process.env.PRITHA_STATE_ROOT!, "private", "pritha-updates");
  await mkdir(directory, { recursive: true });
  const cache = path.join(directory, "check.json");
  const reminder = path.join(directory, "reminder.json");
  const previous = await readFile(cache).catch(() => null);
  const oldReminder = await readFile(reminder).catch(() => null);
  const tag = "v99.1.0";
  const notes = "Updates to local search.";
  try {
    await writeFile(cache, JSON.stringify({ checkedAt: Date.now(), failed: false, release: { tag, notes, assets: [] } }));
    await page.goto("/knowledge");
    const notice = page.getByRole("region", { name: "Pritha update available" });
    await notice.getByRole("button", { name: "Review update" }).click();
    const dialog = page.getByRole("dialog", { name: "Pritha " + tag });
    await expect(dialog.getByText(notes)).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Download source ZIP" })).toHaveAttribute("href",
      "https://github.com/NumericalArt/Pritha/archive/refs/tags/" + tag + ".zip");
    await expect(dialog.getByRole("link", { name: "Desktop installers on GitHub" })).toHaveAttribute("href",
      "https://github.com/NumericalArt/Pritha/releases/tag/" + tag);
    await dialog.getByRole("button", { name: "Remind me tomorrow" }).click();
    await expect(notice).toHaveCount(0);
    const saved = await (await page.request.get("/api/pritha-release")).json();
    expect(saved.snoozedUntil).toBeGreaterThan(Date.now());
    await page.goto("/settings");
    const settings = page.getByRole("region", { name: "Pritha updates" });
    await expect(settings).toContainText("Reminder set for");
    await expect(notice).toHaveCount(0);
    await page.route("**/api/pritha-release?action=check", async route => {
      expect(route.request().method()).toBe("POST");
      await route.fulfill({ json: saved });
    });
    await settings.getByRole("button", { name: "Check for updates" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.route("**/api/pritha-release?action=check", route =>
      route.fulfill({ json: { ...saved, failed: true, release: null, snoozedUntil: null } }));
    await settings.getByRole("button", { name: "Check for updates" }).click();
    await expect(settings).toContainText("GitHub could not be checked");
  } finally {
    if (previous) await writeFile(cache, previous); else await rm(cache, { force: true });
    if (oldReminder) await writeFile(reminder, oldReminder); else await rm(reminder, { force: true });
  }
});
