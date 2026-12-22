import { expect, test } from "@playwright/test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectTechnologyReview, matchShutdowns } from "../../src/lib/proactivity/technology-review";
import { provenanceKnowledge, type Consumer } from "../../src/lib/proactivity/technology-inventory";
import { assessRevisions, readShutdowns } from "../../src/lib/proactivity/technology-sources";

const table = "## Upcoming deprecations\n\n| Shutdown date | Affected model | Status | Recommended replacement | Notice date |\n| --- | --- | --- | --- | --- |\n";
const line = "| **Jan 14, 2027** | `gpt-4.1-mini`, `gpt-4.1-mini-2025-04-14` | Deprecated | `gpt-6-luna` | Oct 14, 2026 |\n";
const vocabulary = "@prefix : <http://www.w3.org/ns/prov#> .\n:generatedAtTime\n a owl:DatatypeProperty ;\n:invalidatedAtTime\n a owl:DatatypeProperty ;\n:wasRevisionOf\n a owl:ObjectProperty ;";
const consumer = (name: string, provider: string, model: string): Consumer => ({ id: name, name, binding: { provider, model, use: "unobserved" } });
const consumers = [consumer("Direct", "openai", "gpt-4.1-mini-2025-04-14"), consumer("Gateway", "openrouter", "openai/gpt-4.1-mini"),
  consumer("Other", "openai", "gpt-4.1-nano"), consumer("Local", "local", "gpt-4.1-mini"), { id: "unknown", name: "Unknown", binding: null }];
const scope = { root: process.env.PRITHA_ROOT!, stateRoot: process.env.PRITHA_STATE_ROOT!, agentParent: process.env.PRITHA_AGENT_PARENT! };
const readInventory = () => ({ consumers, incomplete: false });
const endpoint = "/api/proactivity/technology-review";

test("exact provider, duplicate, neighboring model, changed deadline and withdrawn notice", () => {
  const notices = readShutdowns(table + line + line);
  expect(notices.size).toBe(2);
  const matches = matchShutdowns(consumers, notices);
  expect(matches.affected.map(a => [a.name, a.notice.date])).toEqual([["Direct", "2027-01-14"]]);
  expect(matches.gateway.map(a => a.name)).toEqual(["Gateway"]);
  expect(matches.outside).toBe(2);
  expect(readShutdowns(table + line.replace("Jan 14", "Feb 10")).get("gpt-4.1-mini")?.date).toBe("2027-02-10");
  expect(readShutdowns(table + line.replace("Deprecated", "Withdrawn")).size).toBe(0);
  expect(() => readShutdowns(table + line.replace("Jan 14", "Feb 31"))).toThrow();
  expect(() => readShutdowns("error page")).toThrow();
});

test("discovery is independent of model impact and a failed source never means zero impact", async () => {
  const view = await collectTechnologyReview(scope, { readInventory, readSource: async id => id === "openai" ? "unavailable" : vocabulary });
  expect(view.impact).toBeNull();
  expect(view.sources.openai.verified).toBe(false);
  expect(view.opportunity?.map(r => [r.instructions.map(v => v.id), r.conflict, r.passed])).toEqual([[["v1"], false, true], [["v2"], false, true], [["v1", "v2"], true, true]]);
  const version = { id: "a", scope: "guide", intervalHours: 24, generatedAtTime: "2026-01-01" };
  expect(assessRevisions([version, { ...version, id: "b", wasRevisionOf: "a" }], "guide", "2026-02-01").conflict).toBe(false);
  const partial = await collectTechnologyReview(scope, { readInventory, readSource: async id => id === "openai" ? table + line : "unavailable" });
  expect(partial.impact?.affected).toHaveLength(1);
  expect(partial.opportunity).toBeNull();
  expect(partial.inventory?.unverified).toHaveLength(1);
  const empty = await collectTechnologyReview(scope, { readInventory: () => ({ consumers: [], incomplete: false }), readSource: async id => id === "openai" ? table + line : vocabulary });
  expect(empty.opportunity?.every(r => r.passed)).toBe(true);
});

test("the novelty check distinguishes a known technique, drafts and incomplete coverage", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pritha-provenance-"));
  try {
    mkdirSync(path.join(root, "04_standards"));
    expect(provenanceKnowledge(root)).toBe("unknown");
    mkdirSync(path.join(root, "05_decisions"));
    writeFileSync(path.join(root, "05_decisions", "current.md"), "---\nstatus: accepted\n---\nPreserve version history.\n");
    const file = path.join(root, "04_standards", "test.md");
    writeFileSync(file, "---\nstatus: draft\n---\nPROV-O\n");
    expect(provenanceKnowledge(root)).toBe("unseen");
    writeFileSync(file, "---\nstatus: active\n---\nPROV-O\n");
    expect(provenanceKnowledge(root)).toBe("documented");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("open from Proactivity, review on demand and leave the scheduler untouched", async ({ page, request }) => {
  const library = async () => (await (await request.get("/api/proactivity/tasks")).json());
  const before = await library();
  const view = await collectTechnologyReview(scope, { readInventory, readSource: async id => id === "openai" ? table + line : vocabulary });
  let calls = 0;
  await page.route("**" + endpoint, async route => {
    calls++;
    expect(route.request().method()).toBe("POST");
    await route.fulfill({ json: view });
  });
  await page.goto("/settings#proactivity");
  await page.getByRole("link", { name: "Technology review", exact: true }).filter({ visible: true }).click();
  await page.getByRole("link", { name: "Русский" }).click();
  await expect(page.getByRole("heading", { name: "Затронуты сейчас" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Новые возможности" })).toBeVisible();
  expect(calls).toBe(0);
  await page.getByRole("button", { name: "Запустить обзор" }).click();
  await expect(page.getByRole("link", { name: "Direct" })).toBeVisible();
  await expect(page.getByText(/обнаружен конфликт/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Возможные совпадения у посредников/ })).toBeVisible();
  expect(calls).toBe(1);

  expect((await request.get(endpoint)).status()).toBe(405);
  expect((await request.post(endpoint + "?url=ignored")).status()).toBe(400);
  const actual = await request.post(endpoint);
  expect(actual.ok()).toBe(true);
  const json = await actual.json();
  expect(json.inventory.total).toBeGreaterThan(0);
  expect(json.sources.openai).toHaveProperty("verified");
  expect(json.sources.prov).toHaveProperty("verified");
  const after = await library();
  expect(after.tasks).toEqual(before.tasks);
  expect(after.runs).toEqual(before.runs);
  expect(after.scheduler).toEqual(before.scheduler);
});
