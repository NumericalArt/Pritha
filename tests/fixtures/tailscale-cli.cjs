#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (process.env.FAKE_TAILSCALE_LOG) appendFileSync(process.env.FAKE_TAILSCALE_LOG, args.join(" ") + "\n");
if (args[0] === "version") {
  console.log("1.90.0");
  process.exit(0);
}
if (args[0] === "status" && args[1] === "--json") {
  if (process.env.FAKE_TAILSCALE_AUTH === "0") {
    console.log(JSON.stringify({ BackendState: "NeedsLogin" }));
  } else {
    console.log(JSON.stringify({ BackendState: "Running", Self: { DNSName: "test-host.example.invalid." } }));
  }
  process.exit(0);
}
if (args[0] === "serve" && args[1] === "status" && args[2] === "--json") {
  const upstream = process.env.FAKE_TAILSCALE_UPSTREAM || "http://127.0.0.1:3420";
  console.log(JSON.stringify({ Web: { "test-host.example.invalid:3420": { Handlers: { "/": { Proxy: upstream } } } } }));
  process.exit(0);
}
if (args[0] === "serve" && args[1] === "status") {
  const upstream = process.env.FAKE_TAILSCALE_UPSTREAM || "http://127.0.0.1:3420";
  console.log("https://test-host.example.invalid:3420 (tailnet only)\n|-- " + upstream);
  process.exit(0);
}
if (args[0] === "serve") {
  process.exit(0);
}
console.error("unexpected fake tailscale args: " + args.join(" "));
process.exit(1);
