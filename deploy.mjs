import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import { deploymentDomains } from "./registries.mjs";

function templateArgs(dir) {
  const { rawConfig } = experimental_readRawConfig({});
  const input = process.env.DOMAIN ?? rawConfig.vars?.DOMAIN ?? "workers.dev";
  const { domain, hosts } = deploymentDomains(input);
  const { DOCKERHUB_TOKEN, ...vars } = rawConfig.vars ?? {};
  vars.DOMAIN = domain;

  // Don't replace existing dashboard credentials with the form's placeholders.
  if (vars.DOCKERHUB_USERNAME?.trim() === "-") delete vars.DOCKERHUB_USERNAME;
  const config = join(dir, "wrangler.json");
  const args = ["--config", config];
  writeFileSync(config, JSON.stringify({ ...rawConfig, main: resolve(rawConfig.main), vars }));

  // The form has already written the input to the cloned repo. Keep it out of
  // Wrangler's plaintext bindings and command line during deployment.
  const token = DOCKERHUB_TOKEN?.trim();
  if (token && token !== "-") {
    const file = join(dir, "secrets.json");
    writeFileSync(file, JSON.stringify({ DOCKERHUB_TOKEN: token }), { mode: 0o600 });
    args.push("--secrets-file", file);
  }
  for (const host of hosts) args.push("--domain", host);
  console.log("Registry endpoints:", hosts.length ? hosts.join(", ") : "workers.dev");
  return args;
}

const cli = new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json"));
const local = "wrangler.local.toml";
const dir = existsSync(local) ? null : mkdtempSync(join(tmpdir(), "registry-flow-"));
try {
  const args = dir ? templateArgs(dir) : ["--config", local];
  const result = spawnSync(process.execPath, [fileURLToPath(cli), "deploy", ...args, ...process.argv.slice(2)], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (dir) rmSync(dir, { recursive: true, force: true });
}
