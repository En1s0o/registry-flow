import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import { deploymentDomains } from "./registries.mjs";

const args = ["deploy"];
const local = "wrangler.local.toml";
if (existsSync(local)) {
  // A local configuration owns its own routes. Never combine it with the template.
  args.push("--config", local);
} else {
  // The deploy button writes ordinary variables to the cloned Wrangler config.
  // Runtime secrets are managed by Cloudflare and never passed as CLI arguments.
  const { rawConfig } = experimental_readRawConfig({});
  const input = process.env.DOMAIN ?? rawConfig.vars?.DOMAIN ?? "workers.dev";
  const { domain, hosts } = deploymentDomains(input);
  if (domain !== rawConfig.vars?.DOMAIN) args.push("--var", "DOMAIN:" + domain);
  for (const host of hosts) args.push("--domain", host);
  console.log("Registry endpoints:", hosts.length ? hosts.join(", ") : "workers.dev");
}

const cli = new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json"));
const result = spawnSync(process.execPath, [fileURLToPath(cli), ...args, ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
