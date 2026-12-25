import assert from "node:assert/strict";
import { test } from "node:test";
import { whenBusyRetry } from "./retry.mjs";

const fast = { attempts: 3, waitMs: 1 };
const busy = { code: -32004, message: "preflight queue full; retry later" };

/** Gives the answers in turn, throwing those that are errors. */
function server(...answers) {
  const request = async () => {
    const next = answers[request.calls++];
    if (next.code) throw next;
    return next;
  };
  request.calls = 0;
  return request;
}

test("asks again while the server is busy", async () => {
  const request = server(busy, { status: "TRY_AGAIN_LATER" }, { status: "PENDING" });
  assert.deepEqual(await whenBusyRetry(request, fast), { status: "PENDING" });
  assert.equal(request.calls, 3);
});

test("gives up in the end", async () => {
  await assert.rejects(whenBusyRetry(server(busy, busy, busy), fast), busy);
});

test("other errors are not retried", async () => {
  const request = server({ code: -32600, message: "invalid" });
  await assert.rejects(whenBusyRetry(request, fast));
  assert.equal(request.calls, 1);
});
