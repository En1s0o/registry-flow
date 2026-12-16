import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach } from "node:test";
import { experimental_readRawConfig } from "wrangler";
import { deploymentArgs } from "../deploy.mjs";
import { deploymentDomains } from "../registries.mjs";
import worker from "../worker.js";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

test("the public template only prompts for DOMAIN and serves workers.dev by default", async () => {
  const { rawConfig } = experimental_readRawConfig({ config: "wrangler.toml" });
  assert.deepEqual(Object.keys(rawConfig.vars), ["DOMAIN"]);
  assert.equal(rawConfig.vars.DOMAIN, "workers.dev");
  assert.equal(rawConfig.keep_vars, true);
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(pkg.cloudflare.bindings), ["DOMAIN"]);
  for (const file of [".dev.vars.example", ".env.example"]) {
    assert.equal(existsSync(new URL("../" + file, import.meta.url)), false);
  }
  const request = new Request("https://registry-flow.example.workers.dev/v2/");
  assert.equal((await worker.fetch(request, rawConfig.vars)).status, 200);
});

function tempProject(t) {
  const dir = mkdtempSync(join(tmpdir(), "registry-flow-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only the public config automatically binds domains", t => {
  const dir = tempProject(t);
  const config = join(dir, "wrangler.toml");
  writeFileSync(config, '[vars]\nDOMAIN = "workers.dev"\n');
  assert.deepEqual(deploymentArgs(dir), ["deploy", "--config", config]);
  const { hosts } = deploymentDomains("example.com");
  assert.deepEqual(deploymentArgs(dir, "Example.COM."), [
    "deploy", "--config", config, "--var", "DOMAIN:example.com",
    ...hosts.flatMap(host => ["--domain", host]),
  ]);
  const local = join(dir, "wrangler.local.toml");
  writeFileSync(local, "workers_dev = false\n");
  assert.deepEqual(deploymentArgs(dir, "example.com"), ["deploy", "--config", local]);
});

test("both configs reject Docker Hub credentials without printing their values", t => {
  for (const file of ["wrangler.toml", "wrangler.local.toml"]) {
    const dir = tempProject(t);
    for (const key of ["DOCKERHUB_USERNAME", "DOCKERHUB_TOKEN"]) {
      writeFileSync(join(dir, file), `[vars]\n${key} = "mock-value"\n`);
      assert.throws(() => deploymentArgs(dir), error =>
        error.message.includes("Cloudflare dashboard") && !error.message.includes("mock-value"));
    }
  }
});

test("an owned domain creates exactly five matching registry endpoints", async () => {
  const { domain, hosts } = deploymentDomains(" Images.Example.COM. ");
  assert.equal(domain, "images.example.com");
  const expected = {
    "docker.images.example.com": "registry-1.docker.io",
    "ghcr.images.example.com": "ghcr.io",
    "gcr.images.example.com": "gcr.io",
    "quay.images.example.com": "quay.io",
    "k8s.images.example.com": "registry.k8s.io",
  };
  assert.deepEqual(hosts, Object.keys(expected));
  globalThis.fetch = async url => new Response(new URL(url).hostname);
  for (const host of hosts) {
    const request = new Request("https://" + host + "/v2/demo/manifests/latest");
    assert.equal(await (await worker.fetch(request, { DOMAIN: domain })).text(), expected[host]);
  }
  for (const host of [domain, "other." + domain, "docker.example.com", "demo.example.workers.dev"]) {
    assert.equal((await worker.fetch(new Request("https://" + host + "/v2/"), { DOMAIN: domain })).status, 404);
  }
});

test("reject invalid domains before invoking Wrangler", () => {
  for (const value of ["", null, 42, "localhost", "https://example.com", "*.example.com",
    "example.com/path", "example.com:443", "127.0.0.1", "a..b", "-bad.example",
    "bad-.example", "demo.workers.dev", "a".repeat(64) + ".com", Array(5).fill("a".repeat(50)).join(".")]) {
    assert.throws(() => deploymentDomains(value), /DOMAIN/);
  }
});

test("an explicit registry map still takes precedence over the domain shortcut", async () => {
  const env = { DOMAIN: "example.com", REGISTRIES: { "docker.example.com": "ghcr.io" } };
  globalThis.fetch = async url => new Response(new URL(url).hostname);
  const response = await worker.fetch(new Request("https://docker.example.com/v2/demo/manifests/latest"), env);
  assert.equal(await response.text(), "ghcr.io");
  assert.equal((await worker.fetch(new Request("https://quay.example.com/v2/"), env)).status, 404);
});
