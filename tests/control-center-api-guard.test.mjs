import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import ts from "../interfaces/control-center/node_modules/typescript/lib/typescript.js";

const source = readFileSync("interfaces/control-center/src/lib/security/api-guard.ts", "utf8");

async function loadGuardModule() {
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
  }).outputText;
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pritha-api-guard-test-"));
  const modulePath = path.join(tmp, "api-guard.mjs");
  writeFileSync(modulePath, output, "utf8");
  return {
    module: await import(pathToFileURL(modulePath).href),
    cleanup: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

function headers(values = {}) {
  return new Headers(values);
}

function request(overrides = {}) {
  const { headers: headerOverrides, ...rest } = overrides;
  return {
    url: "http://127.0.0.1:3420/api/realtime/tool",
    method: "POST",
    headers: headers({
      host: "127.0.0.1:3420",
      origin: "http://127.0.0.1:3420",
      "sec-fetch-site": "same-origin",
      ...(headerOverrides || {}),
    }),
    env: overrides.env || {},
    ...rest,
  };
}

test("Control Center API guard blocks untrusted host headers", async () => {
  const loaded = await loadGuardModule();
  try {
    const decision = loaded.module.evaluateApiRequestGuard(request({ headers: { host: "evil.com", origin: "http://evil.com" } }));
    assert.deepEqual(decision, { action: "deny", error: "untrusted_host" });
  } finally {
    loaded.cleanup();
  }
});

test("Control Center API guard blocks cross-origin mutating requests", async () => {
  const loaded = await loadGuardModule();
  try {
    assert.deepEqual(
      loaded.module.evaluateApiRequestGuard(request({ headers: { origin: "https://evil.com", "sec-fetch-site": "same-origin" } })),
      { action: "deny", error: "origin_mismatch" },
    );
    assert.deepEqual(
      loaded.module.evaluateApiRequestGuard(request({ headers: { "sec-fetch-site": "cross-site" } })),
      { action: "deny", error: "cross_site_blocked" },
    );
    assert.deepEqual(loaded.module.evaluateApiRequestGuard(request({ headers: { origin: "not a url" } })), {
      action: "deny",
      error: "bad_origin",
    });
  } finally {
    loaded.cleanup();
  }
});

test("Control Center API guard requires trusted Tailscale identity on tailnet hosts", async () => {
  const loaded = await loadGuardModule();
  try {
    const base = {
      host: "pritha.example.ts.net",
      origin: "https://pritha.example.ts.net",
      "sec-fetch-site": "same-origin",
    };
    assert.deepEqual(loaded.module.evaluateApiRequestGuard(request({ headers: base })), {
      action: "deny",
      error: "untrusted_tailscale_identity",
    });
    assert.deepEqual(
      loaded.module.evaluateApiRequestGuard(
        request({
          headers: { ...base, "tailscale-user-login": "friend@example.com" },
          env: { PRITHA_TAILSCALE_ALLOWED_LOGINS: "operator@example.com" },
        }),
      ),
      { action: "deny", error: "untrusted_tailscale_identity" },
    );
    assert.deepEqual(
      loaded.module.evaluateApiRequestGuard(
        request({
          headers: { ...base, "tailscale-user-login": "operator@example.com" },
          env: { PRITHA_TAILSCALE_ALLOWED_LOGINS: "operator@example.com" },
        }),
      ),
      { action: "allow" },
    );
  } finally {
    loaded.cleanup();
  }
});

test("Control Center API guard accepts loopback and strips spoofed Tailscale identity", async () => {
  const loaded = await loadGuardModule();
  try {
    assert.deepEqual(loaded.module.evaluateApiRequestGuard(request()), { action: "allow" });

    const spoofed = loaded.module.evaluateApiRequestGuard(request({ headers: { "tailscale-user-login": "operator@example.com" } }));
    assert.equal(spoofed.action, "allow");
    assert.equal(spoofed.requestHeaders.get("tailscale-user-login"), null);

    const ipv6 = loaded.module.evaluateApiRequestGuard(
      request({
        headers: {
          host: "[::1]:3420",
          origin: "http://[::1]:3420",
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    assert.deepEqual(ipv6, { action: "allow" });
  } finally {
    loaded.cleanup();
  }
});

function pageRequest(headerOverrides = {}, env = {}) {
  return {
    url: "http://127.0.0.1:3420/dev",
    method: "GET",
    headers: headers({ host: "127.0.0.1:3420", ...headerOverrides }),
    env,
  };
}

test("Control Center request guard applies the Host rule to pages", async () => {
  const loaded = await loadGuardModule();
  try {
    const { evaluateApiRequestGuard, evaluateRequestGuard } = loaded.module;
    const foreign = pageRequest({ host: "rebind.example:3420" });
    // The API-only guard keeps ignoring pages; the proxy uses the full guard.
    assert.deepEqual(evaluateApiRequestGuard(foreign), { action: "allow" });
    assert.deepEqual(evaluateRequestGuard(foreign), { action: "deny", error: "untrusted_host" });
    assert.deepEqual(evaluateRequestGuard(pageRequest({ host: "" })), { action: "deny", error: "untrusted_host" });

    assert.deepEqual(evaluateRequestGuard(pageRequest()), { action: "allow" });
    assert.deepEqual(evaluateRequestGuard(pageRequest({ host: "localhost:3420" })), { action: "allow" });
    assert.deepEqual(evaluateRequestGuard(pageRequest({ host: "[::1]:3420" })), { action: "allow" });
    // Following a link from another site is a GET navigation and stays possible.
    assert.deepEqual(evaluateRequestGuard(pageRequest({ "sec-fetch-site": "cross-site" })), { action: "allow" });
  } finally {
    loaded.cleanup();
  }
});

test("Control Center request guard keeps trusted Tailscale access to pages", async () => {
  const loaded = await loadGuardModule();
  try {
    const { evaluateRequestGuard } = loaded.module;
    const env = { PRITHA_TAILSCALE_ALLOWED_LOGINS: "operator@example.com" };
    const tailnet = { host: "pritha.example.ts.net" };
    assert.deepEqual(evaluateRequestGuard(pageRequest(tailnet, env)), { action: "deny", error: "untrusted_tailscale_identity" });
    assert.deepEqual(
      evaluateRequestGuard(pageRequest({ ...tailnet, "tailscale-user-login": "friend@example.com" }, env)),
      { action: "deny", error: "untrusted_tailscale_identity" },
    );
    assert.deepEqual(
      evaluateRequestGuard(pageRequest({ ...tailnet, "tailscale-user-login": "operator@example.com" }, env)),
      { action: "allow" },
    );
    // A configured tailnet host is the only trusted one; other .ts.net names are not.
    const configured = { ...env, PRITHA_TAILNET_HOSTNAME: "pritha.example.ts.net" };
    assert.deepEqual(
      evaluateRequestGuard(pageRequest({ host: "other.example.ts.net", "tailscale-user-login": "operator@example.com" }, configured)),
      { action: "deny", error: "untrusted_host" },
    );

    const spoofed = evaluateRequestGuard(pageRequest({ "tailscale-user-login": "operator@example.com" }));
    assert.equal(spoofed.action, "allow");
    assert.equal(spoofed.requestHeaders.get("tailscale-user-login"), null);
  } finally {
    loaded.cleanup();
  }
});

test("Control Center request guard treats API requests exactly like the API guard", async () => {
  const loaded = await loadGuardModule();
  try {
    const { evaluateApiRequestGuard, evaluateRequestGuard } = loaded.module;
    const cases = [
      request(),
      request({ headers: { host: "evil.com", origin: "http://evil.com" } }),
      request({ headers: { origin: "https://evil.com" } }),
      request({ headers: { "sec-fetch-site": "cross-site" } }),
      request({ headers: { origin: "not a url" } }),
      request({ headers: { host: "pritha.example.ts.net", origin: "https://pritha.example.ts.net" } }),
    ];
    for (const item of cases) assert.deepEqual(evaluateRequestGuard(item), evaluateApiRequestGuard(item));
  } finally {
    loaded.cleanup();
  }
});

test("Control Center proxy matches every route except build assets", () => {
  const proxySource = readFileSync("interfaces/control-center/src/proxy.ts", "utf8");
  const matchers = /matcher:\s*\[([^\]]+)\]/.exec(proxySource)?.[1].split(",").map(item => item.trim().replace(/^["']|["']$/g, ""));
  assert.equal(matchers?.length, 1);
  const pattern = new RegExp(`^${matchers[0]}$`);
  for (const route of ["/", "/dev", "/task-chat", "/agents/picture-boom", "/api/health", "/api/realtime/tool", "/favicon.png", "/_next/image"]) {
    assert.equal(pattern.test(route), true, `${route} must pass through the guard`);
  }
  assert.equal(pattern.test("/_next/static/chunks/main.js"), false);
  assert.match(proxySource, /evaluateRequestGuard\(/);
});

test("Control Center responses forbid framing and hide the framework", async () => {
  const { default: nextConfig } = await import("../interfaces/control-center/next.config.mjs");
  assert.equal(nextConfig.poweredByHeader, false);
  const rules = await nextConfig.headers();
  const everywhere = rules.find(rule => rule.source === "/:path*");
  const values = Object.fromEntries(everywhere.headers.map(header => [header.key.toLowerCase(), header.value]));
  assert.equal(values["x-frame-options"], "DENY");
  assert.equal(values["x-content-type-options"], "nosniff");
  assert.equal(values["referrer-policy"], "no-referrer");
  assert.equal(values["cache-control"], "no-store, max-age=0, must-revalidate");

  // A config header replaces a route handler's header of the same name, so the
  // framing policy must skip the attachment route, which sends a stricter one.
  assert.equal(values["content-security-policy"], undefined);
  const framing = rules.filter(rule => rule.headers.some(header => header.key === "Content-Security-Policy"));
  assert.equal(framing.length, 1);
  assert.deepEqual(framing[0].headers, [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }]);
  const scope = new RegExp(`^${framing[0].source.replace("/:path", "/")}$`);
  for (const route of ["/", "/dev", "/task-chat", "/api/health", "/api/codex-chat/v1/threads"]) assert.equal(scope.test(route), true, route);
  assert.equal(scope.test("/api/codex-chat/v1/attachments/abc"), false);
  const attachmentRoute = readFileSync("interfaces/control-center/src/app/api/codex-chat/v1/attachments/[attachmentId]/route.ts", "utf8");
  assert.match(attachmentRoute, /"Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'"/);
});
