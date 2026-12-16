// Run in workerd to exercise the real FixedLengthStream implementation.
import worker from "./worker.js";

const url = "https://registry-flow.example.workers.dev/v2/demo/blobs/sha256:" + "a".repeat(64);

function transfer(length, expectFailure) {
  return {
    async test() {
      const original = globalThis.fetch;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2));
          controller.enqueue(Uint8Array.of(3, 4));
          controller.close();
        },
      });
      try {
        globalThis.fetch = async () => new Response(body, { headers: { "Content-Length": length } });
        const response = await worker.fetch(new Request(url));
        if (response.status !== 200 || response.headers.get("content-length") !== String(length)) {
          throw new Error("Unexpected blob response");
        }
        let bytes;
        try {
          bytes = new Uint8Array(await response.arrayBuffer());
        } catch (error) {
          if (expectFailure) return;
          throw error;
        }
        if (expectFailure) throw new Error("Incorrect body length was accepted");
        if (bytes.join() !== "1,2,3,4") throw new Error("Blob changed in transit");
      } finally {
        globalThis.fetch = original;
      }
    },
  };
}

export const exactLength = transfer(4, false);
export const shortBody = transfer(5, true);
export const longBody = transfer(3, true);
