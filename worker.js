// RegistryFlow — public, pull-only OCI registry proxy for Cloudflare Workers.
import { registries } from "./registries.mjs";

const dockerHub = registries.docker;
const knownHosts = new Set([
  ...Object.values(registries),
  "auth.docker.io", "production.cloudflare.docker.com", "production.cloudfront.docker.com",
  "pkg-containers.githubusercontent.com", "cdn.registry.k8s.io", "storage.googleapis.com",
  "cdn.quay.io", "cdn01.quay.io", "cdn02.quay.io", "cdn03.quay.io",
]);
const tokenCache = new Map();

function list(value) {
  return String(value ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
}

// An explicit mapping replaces the default entry points, including workers.dev.
function registryURL(hostname, config, domain = "workers.dev") {
  let host;
  if (config !== undefined) {
    const map = typeof config === "string" ? JSON.parse(config) : config;
    if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error("Invalid REGISTRIES");
    if (!Object.hasOwn(map, hostname)) return;
    host = map[hostname];
  } else if (domain === "workers.dev") {
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
    if (!local && !hostname.endsWith(".workers.dev")) return;
    host = dockerHub;
  } else {
    const label = hostname.split(".", 1)[0];
    if (!Object.hasOwn(registries, label) || hostname !== label + "." + domain) return;
    host = registries[label];
  }
  if (typeof host !== "string" || !host) throw new Error("Invalid registry host");
  const url = new URL("https://" + host);
  if (url.hostname !== host.toLowerCase()) throw new Error("Expected a hostname");
  return url;
}

function failure(status, message) {
  return Response.json({ errors: [{ code: status === 403 ? "DENIED" : "UNKNOWN", message }] }, {
    status,
    headers: status === 405 ? { Allow: "GET, HEAD" } : {},
  });
}

function checkHost(url, extra) {
  const host = url.hostname;
  const allowed = knownHosts.has(host) || extra.includes(host)
    || host.endsWith(".r2.cloudflarestorage.com") || host.endsWith(".pkg.dev");
  if (!allowed || url.protocol !== "https:" || url.port || url.username || url.password) {
    console.warn("Blocked upstream host:", host);
    throw new Error("Untrusted upstream");
  }
}

// Only accept the read endpoints. Never interpret a path or a query as an origin.
function route(path, registry) {
  const parts = /^\/v2\/(.+)\/(manifests\/[^/]+|blobs\/[^/]+|tags\/list|referrers\/[^/]+)$/.exec(path);
  if (!parts) return;
  let [, repo, resource] = parts;
  if (repo.length > 255 || !repo.split("/").every(s => /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(s))) return;
  if (registry === dockerHub && !repo.includes("/")) repo = "library/" + repo;
  if (resource !== "tags/list") {
    const ref = decodeURIComponent(resource.split("/")[1]);
    const digest = /^[a-z][a-z0-9+._-]*:[a-zA-Z0-9=_-]+$/.test(ref);
    if (!digest && !(resource.startsWith("manifests/") && /^[\w][\w.-]{0,127}$/.test(ref))) return;
  }
  return { repo, path: "/v2/" + repo + "/" + resource, blob: resource.startsWith("blobs/") };
}

class UpstreamError extends Error {}

async function readSmallJSON(response, stage) {
  const reader = response.body?.getReader();
  if (!reader || !response.ok || Number(response.headers.get("content-length")) > 65536) {
    await reader?.cancel();
    throw new UpstreamError(stage + " failed (HTTP " + response.status + ")");
  }
  const decoder = new TextDecoder();
  let size = 0, text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65536) {
      await reader.cancel();
      throw new UpstreamError(stage + " response too large");
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new UpstreamError(stage + " returned invalid JSON");
  }
}

async function readToken(response, stage = "Registry token request") {
  const data = await readSmallJSON(response, stage);
  const token = data.token || data.access_token;
  if (typeof token !== "string" || !token || token.length > 16384 || /[^!-~]/.test(token)) {
    throw new UpstreamError("Invalid registry token response");
  }
  const ttl = Math.min(290, Number(data.expires_in ?? 60) - 10);
  return { token, expires: Date.now() + ttl * 1000 };
}

function tokenURL(challenge, repo) {
  if (!/^Bearer\s/i.test(challenge)) return;
  const fields = {};
  for (const [, name, value] of challenge.matchAll(/\b(realm|service)\s*=\s*"([^"]*)"/gi)) {
    fields[name.toLowerCase()] = value;
  }
  if (!fields.realm) return;
  const url = new URL(fields.realm);
  if (fields.service) url.searchParams.set("service", fields.service);
  url.searchParams.set("scope", "repository:" + repo + ":pull");
  return url;
}

const transient = status => [502, 503, 504].includes(status);
class NetworkError extends Error {}

// Cloudflare's deployment form requires a nonempty value for each Secret.
function dockerCredential(value) {
  const text = value?.trim();
  return text === "-" ? undefined : text;
}

function dockerAccount(target, env) {
  if (target.origin !== "https://" + dockerHub) return;
  const username = dockerCredential(env.DOCKERHUB_USERNAME);
  const token = dockerCredential(env.DOCKERHUB_TOKEN);
  if (!username && !token) return;
  if (!username || !token || username.includes(":")) throw new UpstreamError("Invalid Docker Hub configuration");
  return { username, token };
}

async function fetchUpstream(request, target, repo, extra, signal, account) {
  let remaining = 40;
  const key = JSON.stringify([target.origin, repo, account?.username]);
  const base = new Headers({ "Accept-Encoding": "identity" });
  for (const name of ["Accept", "Range", "If-Range", "If-None-Match", "If-Modified-Since", "If-Match"]) {
    if (request.headers.has(name)) base.set(name, request.headers.get(name));
  }

  async function send(url, method, headers) {
    if (remaining-- <= 0 || signal.aborted) throw new Error("Fetch stopped");
    return fetch(url, { method, headers, redirect: "manual", signal })
      .catch(cause => { throw new NetworkError("Upstream unavailable", { cause }); });
  }

  async function follow(url, method, headers) {
    for (let redirects = 0; ; redirects++) {
      checkHost(url, extra);
      const response = await send(url, method, headers);
      if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url };
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || redirects >= 9) throw new Error("Invalid redirect");
      const next = new URL(location, url);
      if (next.origin !== url.origin) {
        headers = new Headers(headers);
        headers.delete("Authorization");
      }
      url = next;
    }
  }

  async function publicRepository(auth) {
    // Check anonymous read access without pulling a manifest or using the Hub management API.
    const anonymous = await readToken(await send(auth, "GET", { Accept: "application/json" }), "Anonymous token request");
    const tags = new URL("/v2/" + repo + "/tags/list?n=1", target.origin);
    const response = await send(tags, "GET", { Authorization: "Bearer " + anonymous.token });
    await response.body?.cancel();
    if ([401, 403, 404].includes(response.status)) return false;
    if (response.status !== 200) throw new UpstreamError("Repository visibility check failed (HTTP " + response.status + ")");
    return true;
  }

  async function load() {
    const headers = new Headers(base);
    const cached = tokenCache.get(key);
    if (cached?.expires > Date.now()) headers.set("Authorization", "Bearer " + cached.token);
    const { response, url } = await follow(target, request.method, headers);
    if (response.status !== 401 || url.origin !== target.origin) return response;
    tokenCache.delete(key);
    const auth = tokenURL(response.headers.get("www-authenticate") ?? "", repo);
    if (!auth) return response;
    await response.body?.cancel();
    const tokenHeaders = new Headers({ Accept: "application/json" });
    if (account) {
      // Never send the PAT to a challenge-controlled destination or redirect.
      if (auth.origin !== "https://auth.docker.io" || auth.pathname !== "/token"
        || auth.username || auth.password) throw new UpstreamError("Unexpected Docker Hub token endpoint");
      auth.search = new URLSearchParams({ service: "registry.docker.io", scope: "repository:" + repo + ":pull" });
      if (!await publicRepository(auth)) return failure(404, "Public repository not found");
      tokenHeaders.set("Authorization", "Basic " + btoa(account.username + ":" + account.token));
    }
    const tokenResponse = account
      ? await send(auth, "GET", tokenHeaders)
      : (await follow(auth, "GET", tokenHeaders)).response;
    const entry = await readToken(tokenResponse);
    if (tokenCache.size >= 128) tokenCache.delete(tokenCache.keys().next().value);
    tokenCache.set(key, entry);
    headers.set("Authorization", "Bearer " + entry.token);
    return (await follow(target, request.method, headers)).response;
  }

  // Retry only before returning a response body. Docker owns any later Range retry.
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await load();
      if (attempt === 2 || !transient(response.status)) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 2 || signal.aborted || !(error instanceof NetworkError)) throw error;
    }
  }
}

function fixedBody(body, headers, abort) {
  const length = Number(headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || typeof FixedLengthStream === "undefined") return body;

  // The client must be able to drain the readable side while pipeTo is running.
  const stream = new FixedLengthStream(length);
  body.pipeTo(stream.writable, { signal: abort.signal }).catch(() => abort.abort());
  return stream.readable;
}

async function handle(request, env) {
  const ips = list(env.ALLOW_IPS);
  if (ips.length && !ips.includes(request.headers.get("CF-Connecting-IP")?.toLowerCase())) {
    return failure(403, "Client IP denied");
  }
  if (!["GET", "HEAD"].includes(request.method)) return failure(405, "Pull only");
  const url = new URL(request.url);
  let target;
  try {
    target = registryURL(url.hostname, env.REGISTRIES, env.DOMAIN);
  } catch {
    return failure(500, "Invalid registry configuration");
  }
  if (!target) return failure(404, "Unknown registry");
  const extra = list(env.EXTRA_UPSTREAM_HOSTS);
  checkHost(target, extra);

  const head = request.method === "HEAD";
  if (url.pathname === "/v2/" || url.pathname === "/v2") {
    return new Response(head ? null : "{}", { headers: {
      "Docker-Distribution-Api-Version": "registry/2.0", "Content-Type": "application/json",
    } });
  }
  const resource = route(url.pathname, target.hostname);
  if (!resource) return failure(404, "Unknown registry endpoint");
  target.pathname = resource.path;
  target.search = url.search;
  const abort = new AbortController();
  if (request.signal.aborted) return failure(499, "Client disconnected");
  request.signal.addEventListener("abort", () => abort.abort(), { once: true });
  const account = dockerAccount(target, env);
  const response = await fetchUpstream(request, target, resource.repo, extra, abort.signal, account);
  const headers = new Headers(response.headers);
  if (account) headers.delete("docker-ratelimit-source");
  for (const name of ["connection", "transfer-encoding", "set-cookie", "www-authenticate", "location"]) {
    headers.delete(name);
  }
  headers.set("Docker-Distribution-Api-Version", "registry/2.0");
  let body = head ? null : response.body;
  if (env.BUFFER_MODE !== "native" && body && resource.blob && response.status === 200
    && !request.headers.has("Range") && (headers.get("content-encoding") || "identity").toLowerCase() === "identity") {
    body = fixedBody(body, headers, abort);
  }
  return new Response(body, { status: response.status, headers, encodeBody: "manual" });
}

export default {
  async fetch(request, env = {}) {
    try {
      return await handle(request, env);
    } catch (error) {
      if (error instanceof URIError) return failure(400, "Invalid request path");
      if (error instanceof UpstreamError) return failure(502, error.message);
      return failure(502, "Registry request failed");
    }
  },
};
