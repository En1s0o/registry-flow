import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import { deploymentDomains } from "./registries.mjs";

export function deploymentArgs(dir, domainOverride) {
  const local = join(dir, "wrangler.local.toml");
  const config = existsSync(local) ? local : join(dir, "wrangler.toml");
  const { rawConfig } = experimental_readRawConfig({ config });
  const vars = rawConfig.vars ?? {};
  // Protect dashboard credentials in both the public and private configurations.
  if ("DOCKERHUB_USERNAME" in vars || "DOCKERHUB_TOKEN" in vars) {
    throw new Error("Remove DOCKERHUB_USERNAME and DOCKERHUB_TOKEN from [vars] and configure them in the Cloudflare dashboard.");
  }

  const args = ["deploy", "--config", config];
  if (config === local) return args;
  const { domain, hosts } = deploymentDomains(domainOverride ?? vars.DOMAIN ?? "workers.dev");
  if (domain !== vars.DOMAIN) args.push("--var", "DOMAIN:" + domain);
  for (const host of hosts) args.push("--domain", host);
  console.log("Registry endpoints:", hosts.length ? hosts.join(", ") : "workers.dev");
  return args;
}

if (import.meta.main) {
  const args = deploymentArgs(process.cwd(), process.env.DOMAIN);
  const cli = new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json"));
  const result = spawnSync(process.execPath, [fileURLToPath(cli), ...args, ...process.argv.slice(2)], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
