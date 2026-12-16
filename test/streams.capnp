using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [(
    name = "registry-flow",
    worker = (
      compatibilityDate = "2026-11-17",
      modules = [
        (name = "streams.mjs", esModule = embed "streams.mjs"),
        (name = "worker.js", esModule = embed "../worker.js"),
        (name = "registries.mjs", esModule = embed "../registries.mjs")
      ]
    )
  )]
);
