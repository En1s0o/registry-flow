import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import { deploymentDomains } from "./registries.mjs";

const args = ["deploy"];
const local = "wrangler.local.toml";
if (existsSync(local)) {
  args.push("--config", local);
} else {
  const { rawConfig } = experimental_readRawConfig({});
  const vars = rawConfig.vars ?? {};
  // Older templates may still declare bindings that would overwrite dashboard credentials.
  if ("DOCKERHUB_USERNAME" in vars || "DOCKERHUB_TOKEN" in vars) {
    throw new Error("Remove DOCKERHUB_USERNAME and DOCKERHUB_TOKEN from [vars] and configure them in the Cloudflare dashboard.");
  }
  const { domain, hosts } = deploymentDomains(process.env.DOMAIN ?? vars.DOMAIN ?? "workers.dev");
  if (domain !== vars.DOMAIN) args.push("--var", "DOMAIN:" + domain);
  for (const host of hosts) args.push("--domain", host);
  console.log("Registry endpoints:", hosts.length ? hosts.join(", ") : "workers.dev");
}

const cli = new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json"));
const result = spawnSync(process.execPath, [fileURLToPath(cli), ...args, ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
