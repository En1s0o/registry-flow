// The deployment command and request handler must agree on these five labels.
export const registries = {
  docker: "registry-1.docker.io",
  ghcr: "ghcr.io",
  gcr: "gcr.io",
  quay: "quay.io",
  k8s: "registry.k8s.io",
};

export function deploymentDomains(input) {
  if (typeof input !== "string") throw new Error("DOMAIN must be a hostname");
  const domain = input.trim().toLowerCase().replace(/\.$/, "");
  if (domain === "workers.dev") return { domain, hosts: [] };
  const labels = domain.split(".");
  if (labels.length < 2 || domain.endsWith(".workers.dev") || /^\d+$/.test(labels.at(-1))
      || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error("Use workers.dev or a DNS name such as example.com for DOMAIN");
  }
  const hosts = Object.keys(registries).map(label => label + "." + domain);
  if (hosts.some(host => host.length > 253)) throw new Error("DOMAIN is too long");
  return { domain, hosts };
}
