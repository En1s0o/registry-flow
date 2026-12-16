import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import { parseEnv } from "node:util";
import { experimental_readRawConfig } from "wrangler";
import { deploymentDomains } from "../registries.mjs";
import worker from "../worker.js";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

test("the public template only prompts for DOMAIN and two prefilled Docker Hub secrets", () => {
  const { rawConfig } = experimental_readRawConfig({ config: "wrangler.toml" });
  assert.deepEqual({ ...rawConfig.vars }, { DOMAIN: "workers.dev" });
  const secrets = parseEnv(readFileSync(new URL("../.dev.vars.example", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(secrets).sort(), ["DOCKERHUB_TOKEN", "DOCKERHUB_USERNAME"]);
  assert.ok(Object.values(secrets).every(value => value === "-"));
});

test("default template accepts workers.dev and does not bind custom domains", async () => {
  const { domain, hosts } = deploymentDomains("workers.dev");
  assert.deepEqual(hosts, []);
  const url = new URL("https://registry-flow.example.workers.dev/v2/");
  assert.equal((await worker.fetch(new Request(url), { DOMAIN: domain })).status, 200);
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
