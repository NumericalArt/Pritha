import { expect, test } from "@playwright/test";

const foreignHost = { Host: "rebind.example:3420" };

test("pages and API refuse a request with an untrusted Host", async ({ request }) => {
  for (const route of ["/", "/dev", "/task-chat", "/agents", "/settings", "/voice"]) {
    const denied = await request.get(route, { headers: foreignHost, maxRedirects: 0 });
    expect(denied.status(), route).toBe(403);
    expect(await denied.text(), route).toBe("Forbidden\n");
  }
  const api = await request.get("/api/health", { headers: foreignHost });
  expect(api.status()).toBe(403);
  expect(await api.json()).toEqual({ ok: false, error: "untrusted_host" });
});

test("pages load on loopback and forbid framing", async ({ page, request }) => {
  for (const route of ["/dev", "/task-chat"]) {
    const response = await request.get(route);
    expect(response.status(), route).toBe(200);
    const headers = response.headers();
    expect(headers["content-security-policy"], route).toContain("frame-ancestors 'none'");
    expect(headers["x-frame-options"], route).toBe("DENY");
    expect(headers["x-content-type-options"], route).toBe("nosniff");
    expect(headers["referrer-policy"], route).toBe("no-referrer");
    expect(headers["x-powered-by"], route).toBeUndefined();
  }
  const api = await request.get("/api/health");
  expect(api.ok()).toBe(true);
  expect(api.headers()["x-frame-options"]).toBe("DENY");
  expect(api.headers()["x-powered-by"]).toBeUndefined();

  // The application still renders and loads its scripts with the headers in place.
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/dev");
  await expect(page.locator("body")).toContainText("Developer");
  expect(errors).toEqual([]);
});

test("the attachment route keeps its own stricter policy", async ({ request, baseURL }) => {
  const id = crypto.randomUUID();
  const url = `/api/codex-chat/v1/attachments/${id}`;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2qYIAAAAASUVORK5CYII=", "base64");
  const put = await request.put(url, { headers: { origin: new URL(baseURL!).origin, "x-attachment-name": "pixel.png", "content-type": "image/png" }, data: png });
  expect(put.status()).toBe(201);
  const get = await request.get(url);
  expect(get.status()).toBe(200);
  // The site-wide framing policy must not replace the sandbox of stored files.
  expect(get.headers()["content-security-policy"]).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
  expect(get.headers()["x-frame-options"]).toBe("DENY");
  expect(get.headers()["x-content-type-options"]).toBe("nosniff");
});
