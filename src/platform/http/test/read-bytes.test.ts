import { expect, it, vi } from "vitest";
import { readBytes } from "../read-bytes.ts";

const inChunks = (sizes: number[], headers: Record<string, string> = {}) => {
  const cancel = vi.fn();
  const pending = [...sizes];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const size = pending.shift();
        if (size === undefined) controller.close();
        else controller.enqueue(new Uint8Array(size).fill(size));
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  // Not a real Request, which would correct the header we want to be wrong.
  return { request: { headers: new Headers(headers), body } as unknown as Request, cancel, pending };
};

it("puts together a body that arrives in pieces, up to the very limit", async () => {
  expect(await readBytes(inChunks([1, 2, 1]).request, 4)).toEqual(new Uint8Array([1, 2, 2, 1]));
});

it("stops reading as soon as it goes over, whatever the client said it was", async () => {
  const { request, cancel, pending } = inChunks([3, 3, 3, 3], { "content-length": "3" });
  expect(await readBytes(request, 4)).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  expect(pending).toHaveLength(2);
});

it("does not read one that already says it is too large", async () => {
  const { request, pending } = inChunks([3], { "content-length": "5" });
  expect(await readBytes(request, 4)).toBeUndefined();
  expect(pending).toHaveLength(1);
});
