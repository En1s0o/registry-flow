import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const manifest = "/v2/alpine/manifests/latest";
const blob = "/v2/alpine/blobs/sha256:" + "a".repeat(64);
const defaultHost = "registry-flow.example.workers.dev";
const registries = {
  "docker.example.com": "registry-1.docker.io",
  "ghcr.example.com": "ghcr.io",
  "gcr.example.com": "gcr.io",
  "quay.example.com": "quay.io",
  "k8s.example.com": "registry.k8s.io",
};
const proxy = (path = blob, env = {}, init = {}, host = defaultHost) =>
  worker.fetch(new Request("https://" + host + path, init), env);

function mock(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(new Request(url, init));
    return handler(calls.at(-1), calls.length);
  };
  return calls;
}

function dataStream(bytes, step = 73001, fail = false) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        if (fail) throw new Error("broken connection");
        return controller.close();
      }
      controller.enqueue(bytes.subarray(offset, offset + step));
      offset += step;
    },
  }, { highWaterMark: 0 });
}

test("workers.dev and local development use Docker Hub without configuration", async () => {
  const calls = mock(() => new Response("ok"));
  for (const entry of [defaultHost, "localhost", "127.0.0.1", "[::1]"]) {
    assert.equal((await proxy(manifest, {}, {}, entry)).status, 200);
    assert.equal(calls.at(-1).url, "https://registry-1.docker.io/v2/library/alpine/manifests/latest");
  }
  assert.equal((await proxy(manifest, {}, {}, "docker.example.com")).status, 404);
  assert.equal(calls.length, 4);
});

test("explicit mappings replace the defaults and keep the selected registry and query", async () => {
  const calls = mock(() => new Response("ok"));
  const env = { REGISTRIES: registries };
  for (const [entry, host] of Object.entries(registries)) {
    const res = await proxy(manifest, env, {}, entry);
    assert.equal(res.status, 200);
    const expected = entry === "docker.example.com" ? "/v2/library/alpine/manifests/latest" : manifest;
    assert.equal(calls.at(-1).url, "https://" + host + expected);
  }
  assert.equal((await proxy(manifest, env)).status, 404);
  assert.equal((await proxy(manifest, { REGISTRIES: {} })).status, 404);
  await proxy("/v2/team/image/tags/list?n=4&last=v1");
  assert.equal(calls.at(-1).url, "https://registry-1.docker.io/v2/team/image/tags/list?n=4&last=v1");
});

test("invalid registry configuration fails before fetching", async () => {
  const calls = mock(() => new Response("unexpected"));
  for (const config of ["{", "null", "[]", 1, null, { [defaultHost]: 123 },
    { [defaultHost]: "" }, { [defaultHost]: "ghcr.io/path" }]) {
    assert.equal((await proxy(manifest, { REGISTRIES: config })).status, 500);
  }
  assert.equal(calls.length, 0);
});

test("local ping, method and endpoint restrictions, client IP and custom registry", async () => {
  const calls = mock(() => new Response("ok"));
  const res = await proxy("/v2/");
  assert.equal(res.headers.get("docker-distribution-api-version"), "registry/2.0");
  assert.equal((await proxy("/v2/", {}, { method: "HEAD" })).body, null);
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    assert.equal((await proxy(blob, {}, { method })).status, 405);
  }
  for (const path of ["/", "/v2/_catalog", "/v2/foo/blobs/uploads/", "/v2/foo/manifests/a%2fb"]) {
    assert.equal((await proxy(path)).status, 404);
  }
  const env = { ALLOW_IPS: "192.0.2.1, 2001:db8::1", REGISTRIES: JSON.stringify({ [defaultHost]: "oci.example.org" }) };
  assert.equal((await proxy(blob, env, { headers: { "X-Forwarded-For": "192.0.2.1" } })).status, 403);
  const init = { headers: { "CF-Connecting-IP": "2001:db8::1" } };
  assert.equal((await proxy(blob, env, init, "invalid.test")).status, 404);
  assert.equal((await proxy(blob, env, init)).status, 502);
  assert.equal(calls.length, 0);
  env.EXTRA_UPSTREAM_HOSTS = "oci.example.org";
  assert.equal((await proxy(blob, env, init)).status, 200);
  assert.equal(calls[0].url, "https://oci.example.org" + blob);
});

const challenge = (realm = "https://auth.docker.io/token") => new Response(null, {
  status: 401,
  headers: { "WWW-Authenticate": 'Bearer realm="' + realm + '",service="registry.docker.io"' },
});

test("anonymous Bearer challenge, cache per repository and origin, stripped headers on redirects", async () => {
  const calls = mock(request => {
    const { hostname } = new URL(request.url);
    if (hostname === "auth.docker.io") return Response.json({ access_token: "example", expires_in: 300 });
    if (hostname === "production.cloudflare.docker.com") return new Response("blob", { headers: { "Set-Cookie": "x" } });
    if (!request.headers.has("authorization")) return challenge();
    return Response.redirect("https://production.cloudflare.docker.com/layer?signature=test", 307);
  });
  const path = "/v2/demo/auth/manifests/latest";
  const res = await proxy(path, {}, { headers: { Authorization: "Basic ignored", Cookie: "ignored", Accept: "application/json" } });
  assert.equal(await res.text(), "blob");
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].headers.get("authorization"), null);
  assert.equal(calls[0].headers.get("cookie"), null);
  assert.equal(new URL(calls[1].url).searchParams.get("scope"), "repository:demo/auth:pull");
  assert.equal(calls[2].headers.get("authorization"), "Bearer example");
  assert.equal(calls[3].headers.get("authorization"), null);
  assert.equal(calls[3].headers.get("accept"), "application/json");
  await proxy(path);
  assert.equal(calls.length, 6);
  await proxy(path, { REGISTRIES: registries }, {}, "ghcr.example.com");
  assert.equal(calls[6].headers.get("authorization"), null);
  await proxy("/v2/demo/other/manifests/latest");
  assert.equal(calls[10].headers.get("authorization"), null);
});

const hubAccount = { DOCKERHUB_USERNAME: "example", DOCKERHUB_TOKEN: "mock-pat" };

test("Docker Hub placeholders use the anonymous token exchange and cache", async () => {
  const path = "/v2/demo/placeholders/manifests/latest";
  const calls = mock(req => {
    if (new URL(req.url).hostname === "auth.docker.io") return Response.json({ token: "anonymous" });
    return req.headers.has("authorization") ? new Response("ok") : challenge();
  });
  for (const env of [
    { DOCKERHUB_USERNAME: "-", DOCKERHUB_TOKEN: "-" },
    { DOCKERHUB_USERNAME: " - ", DOCKERHUB_TOKEN: " - " },
    {},
  ]) {
    assert.equal((await proxy(path, env)).status, 200);
  }
  assert.deepEqual(calls.map(req => req.headers.get("authorization")), [
    null, null, "Bearer anonymous", "Bearer anonymous", "Bearer anonymous",
  ]);
});

function dockerChallenge(i) {
  if (i === 1) return challenge("https://auth.docker.io/token?account=other&scope=registry:catalog:*");
  if (i === 2) return Response.json({ token: "public" });
  if (i === 3) return Response.json({ tags: ["latest"] });
}

test("inaccessible repositories never receive an authenticated request", async () => {
  for (const status of [401, 403, 404, 429]) {
    const calls = mock((_, i) => i < 3 ? dockerChallenge(i) : new Response(null, { status }));
    const res = await proxy("/v2/team/test/manifests/latest", hubAccount);
    assert.equal(res.status, status === 429 ? 502 : 404);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].url, "https://registry-1.docker.io/v2/team/test/tags/list?n=1");
    assert.deepEqual(calls.map(r => r.headers.get("authorization")), [null, null, "Bearer public"]);
  }
});

test("Docker Hub PAT is confined to the official token exchange and restricted to repository pull", async () => {
  const calls = mock((req, i) => {
    if (i <= 3) return dockerChallenge(i);
    if (i === 4) return Response.json({ token: "pull-only" });
    if (i === 5) return Response.redirect("https://production.cloudflare.docker.com/layer", 307);
    return new Response("ok", { headers: { "Docker-RateLimit-Source": "internal" } });
  });
  const res = await proxy("/v2/busybox/manifests/latest", hubAccount, { headers: { Authorization: "Basic ignored" } });
  assert.equal(await res.text(), "ok");
  assert.equal(res.headers.has("docker-ratelimit-source"), false);
  assert.deepEqual(calls.map(req => req.headers.get("authorization")), [
    null, null, "Bearer public", "Basic " + btoa("example:mock-pat"), "Bearer pull-only", null,
  ]);
  assert.equal(calls[3].url, "https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fbusybox%3Apull");
  assert.equal(calls[3].redirect, "manual");
  assert.ok(calls.every(req => !req.url.includes(hubAccount.DOCKERHUB_TOKEN)));
});

test("cached bearer tokens are isolated between anonymous pulls, accounts and registries", async () => {
  const path = "/v2/team/isolated/manifests/latest";
  const calls = mock((req, i) => {
    if (new URL(req.url).hostname === "auth.docker.io") return Response.json({ token: "issued-" + i });
    return req.headers.has("authorization") ? new Response("ok") : challenge();
  });
  await proxy(path);
  await proxy(path, hubAccount);
  await proxy(path, hubAccount);
  await proxy(path, { ...hubAccount, DOCKERHUB_USERNAME: "other" });
  await proxy(path);
  await proxy(path, { ...hubAccount, REGISTRIES: registries }, {}, "ghcr.example.com");
  assert.deepEqual(calls.map(req => req.headers.get("authorization")), [
    null, null, "Bearer issued-2",
    null, null, "Bearer issued-5", "Basic " + btoa("example:mock-pat"), "Bearer issued-7",
    "Bearer issued-7",
    null, null, "Bearer issued-11", "Basic " + btoa("other:mock-pat"), "Bearer issued-13",
    "Bearer issued-2",
    null, null, "Bearer issued-17",
  ]);
});

test("a cached token is reused until its refresh window, then replaced", async t => {
  let now = Date.now(), issued = 0;
  t.mock.method(Date, "now", () => now);
  const path = "/v2/team/expiry/manifests/latest";
  const calls = mock(req => {
    if (new URL(req.url).hostname === "auth.docker.io") {
      return Response.json({ token: "issued-" + ++issued, expires_in: 60 });
    }
    return req.headers.has("authorization") ? new Response("ok") : challenge();
  });
  for (const [seconds, expected] of [[0, 1], [49, 1], [1, 2], [61, 3]]) {
    now += seconds * 1000;
    assert.equal((await proxy(path)).status, 200);
    assert.equal(issued, expected);
    assert.equal(calls.at(-1).headers.get("authorization"), "Bearer issued-" + expected);
  }
});

test("a 401 invalidates a cached token before its expiry", async () => {
  const path = "/v2/team/refresh/manifests/latest";
  let issued = 0;
  mock(req => {
    if (new URL(req.url).hostname === "auth.docker.io") return Response.json({ token: "issued-" + ++issued });
    return req.headers.get("authorization") === "Bearer issued-" + expected ? new Response("ok") : challenge();
  });
  let expected = 1;
  assert.equal((await proxy(path)).status, 200);
  expected = 2;
  assert.equal((await proxy(path)).status, 200);
  assert.equal(issued, 2);
});

test("Docker Hub credentials never follow substituted realms or token redirects", async () => {
  for (const realm of ["https://ghcr.io/token", "http://auth.docker.io/token", "https://auth.docker.io/other"]) {
    const calls = mock(() => challenge(realm));
    assert.equal((await proxy(manifest, hubAccount)).status, 502);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.has("authorization"), false);
  }
  for (const url of ["https://auth.docker.io/other", "https://ghcr.io/token"]) {
    const calls = mock((req, i) => i <= 3 ? dockerChallenge(i) : Response.redirect(url));
    assert.equal((await proxy(manifest, hubAccount)).status, 502);
    assert.equal(calls.length, 4);
  }
});

test("partial and rejected Docker Hub credentials never silently downgrade or expose upstream errors", async () => {
  const calls = mock((req, i) => i <= 3 ? dockerChallenge(i) : new Response("sensitive detail", { status: 401 }));
  for (const env of [
    { DOCKERHUB_USERNAME: "example" }, { DOCKERHUB_TOKEN: "mock-pat" },
    { ...hubAccount, DOCKERHUB_USERNAME: "-" }, { ...hubAccount, DOCKERHUB_TOKEN: " - " },
  ]) {
    assert.equal((await proxy(manifest, env)).status, 502);
  }
  assert.equal(calls.length, 0);
  const res = await proxy(manifest, hubAccount);
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /sensitive|mock-pat/);
  assert.equal(calls.length, 4);
});

test("untrusted redirects, authentication endpoints and oversized token responses are rejected", async () => {
  for (const url of ["http://ghcr.io/foo", "https://ghcr.io.evil.test/", "https://ghcr.io:8443/", "https://user@ghcr.io/"]) {
    const calls = mock(() => Response.redirect(url));
    assert.equal((await proxy()).status, 502);
    assert.equal(calls.length, 1);
  }
  const calls = mock(() => challenge("https://unlisted.example.org/token"));
  assert.equal((await proxy()).status, 502);
  assert.equal(calls.length, 1);
  for (const size of [16385, 65537]) {
    const tokens = mock((_, i) => i === 1 ? challenge() : Response.json({ token: "a".repeat(size) }));
    assert.equal((await proxy()).status, 502);
    assert.equal(tokens.length, 2);
  }
});

test("a registry 429 passes through with retry information and no extra attempts", async () => {
  const calls = mock(() => new Response("rate limited", {
    status: 429, headers: { "Retry-After": "60", "RateLimit-Remaining": "0" },
  }));
  const res = await proxy(manifest);
  assert.equal(calls.length, 1);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
  assert.equal(res.headers.get("ratelimit-remaining"), "0");
  assert.equal(await res.text(), "rate limited");
});

test("initial connection retries and redirect cap are bounded", async () => {
  const calls = mock((_, i) => {
    if (i === 1) throw new Error("network");
    return new Response(null, { status: i === 2 ? 503 : 200 });
  });
  assert.equal((await proxy()).status, 200);
  assert.equal(calls.length, 3);
  const redirects = mock(() => Response.redirect("https://ghcr.io/loop"));
  assert.equal((await proxy()).status, 502);
  assert.equal(redirects.length, 10);
});

// Node lacks FixedLengthStream. Use real Web Streams to check the selected
// length, propagation of failures and cancellation without copying the blob.
function installFixed(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "FixedLengthStream");
  const sinks = [];
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor(length) {
      super();
      sinks.push({ length, readable: this.readable });
    }
  };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "FixedLengthStream", previous);
    else delete globalThis.FixedLengthStream;
  });
  return sinks;
}

const payload = Buffer.from(Uint8Array.from({ length: 256 * 1024 + 17 }, (_, i) => i % 251));
for (const mode of [undefined, "fixed", "unknown", "native"]) {
  test((mode ?? "default") + " forwards a full blob without a JS reader", async t => {
    const sinks = installFixed(t);
    const source = dataStream(payload);
    const reader = t.mock.method(source, "getReader");
    const calls = mock(() => new Response(source, { headers: {
      "Content-Length": payload.length, "Docker-Content-Digest": "sha256:test",
    } }));
    const res = await proxy(blob, { BUFFER_MODE: mode });
    if (mode === "native") {
      assert.equal(res.body, source);
      assert.equal(sinks.length, 0);
    } else {
      assert.equal(sinks.length, 1);
      assert.equal(sinks[0].length, payload.length);
      assert.equal(res.body, sinks[0].readable);
    }
    assert.equal(reader.mock.callCount(), 0);
    assert.equal(res.headers.get("content-length"), String(payload.length));
    assert.equal(res.headers.get("docker-content-digest"), "sha256:test");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), payload);
    assert.equal(calls.length, 1);
  });
}

test("fixed bypasses HEAD, manifests, encoded data, errors and unusable lengths", async t => {
  const sinks = installFixed(t);
  const calls = mock(() => new Response(null, { headers: { "Content-Length": "42" } }));
  const head = await proxy(blob, {}, { method: "HEAD" });
  assert.equal(calls[0].method, "HEAD");
  assert.equal(head.body, null);
  assert.equal(head.headers.get("content-length"), "42");
  for (const [path, status, headers] of [
    [manifest, 200, { "Content-Length": "2" }],
    [blob, 200, { "Content-Encoding": "gzip", "Content-Length": "2" }],
    [blob, 404, { "Content-Length": "2" }],
    [blob, 200, {}],
    ...["0", "-1", "1.5", "invalid", "9007199254740992"].map(length =>
      [blob, 200, { "Content-Length": length }]),
  ]) {
    const upstream = new Response("ok", { status, headers });
    mock(() => upstream);
    const res = await proxy(path);
    assert.equal(res.body, upstream.body);
    assert.equal(res.status, status);
    await res.body.cancel();
  }
  assert.equal(sinks.length, 0);
});

test("fixed passes through when FixedLengthStream is unavailable", async () => {
  const upstream = new Response("ok", { headers: { "Content-Length": 2 } });
  mock(() => upstream);
  assert.equal((await proxy()).body, upstream.body);
  await upstream.body.cancel();
});

for (const mode of ["native", "fixed"]) {
  const env = { BUFFER_MODE: mode };
  test(mode + " preserves client Range and If-Range on retries and redirects", async t => {
    const sinks = installFixed(t);
    const part = new Response("xy", { status: 206, headers: {
      "Content-Range": "bytes 6-7/8", "Content-Length": 2, "Accept-Ranges": "bytes",
    } });
    const calls = mock((_, n) => {
      if (n === 1) return new Response(null, { status: 503 });
      if (n === 2) return Response.redirect("https://production.cloudflare.docker.com/layer", 307);
      return part;
    });
    const res = await proxy(blob, env, { headers: { Range: "bytes=6-", "If-Range": '"v1"' } });
    assert.equal(calls.length, 3);
    for (const req of calls) {
      assert.equal(req.headers.get("range"), "bytes=6-");
      assert.equal(req.headers.get("if-range"), '"v1"');
    }
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes 6-7/8");
    assert.equal(res.headers.get("content-length"), "2");
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.body, part.body);
    assert.equal(await res.text(), "xy");
    const ignored = new Response("full", { headers: { "Content-Length": 4 } });
    mock(() => ignored);
    const full = await proxy(blob, env, { headers: { Range: "bytes=1-" } });
    assert.equal(full.status, 200);
    assert.equal(full.body, ignored.body);
    assert.equal(sinks.length, 0);
  });

  test(mode + " does not replay a partially transferred body", async t => {
    installFixed(t);
    const calls = mock(() => new Response(dataStream(payload.subarray(0, 32), 16, true),
      { headers: { "Content-Length": 64 } }));
    await assert.rejects((await proxy(blob, env)).arrayBuffer(), /broken connection/);
    assert.equal(calls.length, 1);
  });

  test(mode + " cancels upstream when the client stops reading", { timeout: 2000 }, async t => {
    installFixed(t);
    const cancelled = Promise.withResolvers();
    mock(() => new Response(new ReadableStream({
      pull(c) { c.enqueue(Uint8Array.of(1)); },
      cancel() { cancelled.resolve(); },
    }), { headers: { "Content-Length": 64 } }));
    const reader = (await proxy(blob, env)).body.getReader();
    await reader.read();
    await reader.cancel();
    await cancelled.promise;
  });
}
