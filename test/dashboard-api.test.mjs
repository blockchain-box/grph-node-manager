import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createFoundationApi } from "@grph-net/node-manager/dashboard/api.mjs";

function client(options) {
  const dispatch = createFoundationApi({
    maxBytes: 128,
    authorize: () => null,
    ...options,
  });
  return (path, body, type = "application/json") => {
    const req = Readable.from([Buffer.from(body ?? "")]);
    req.method = body === undefined ? "GET" : "POST";
    req.headers = { "content-type": type };
    return dispatch(
      req,
      new URL("/api/" + path, "http://localhost"),
      (status, data) => ({ status, data }),
    );
  };
}

test("profile and vault writes honor host policy and reject malformed requests", async () => {
  const profile = {
    status: () => ({ network: "dev" }),
    act: () => assert.fail(),
  };
  const call = client({
    workspace: { networks: { dev: profile }, vault: () => assert.fail() },
    authorize: () => ({ status: 404, error: "Unavailable" }),
  });
  assert.deepEqual((await call("foundation/devnet")).data, { network: "dev" });
  assert.equal((await call("foundation/profiles/dev", "{}")).status, 404);
  assert.equal((await call("foundation/vault", "{}")).status, 404);
  assert.equal((await call("foundation/vault", "[]")).status, 400);
  assert.equal((await call("foundation/vault", "{")).status, 400);
  assert.equal(
    (await call("foundation/vault", "{}", "text/plain")).status,
    415,
  );
  assert.equal((await call("foundation/vault", " ".repeat(129))).status, 413);
  assert.equal((await call("jobs", "{}")).status, 404);
});

test("node actions serialize across endpoints and release the lock after failure", async () => {
  const started = Promise.withResolvers();
  const operation = Promise.withResolvers();
  const call = client({
    workspace: { networks: {}, vault: () => "ready" },
    manageNode() {
      started.resolve();
      return operation.promise;
    },
  });
  const first = call("node-manager", "{}");
  await started.promise;
  assert.equal((await call("foundation/vault", "{}")).status, 409);
  operation.reject(Error("operation failed"));
  await assert.rejects(first, /operation failed/);
  assert.equal((await call("foundation/vault", "{}")).data, "ready");
});

test("managed profiles cannot be overwritten or silently included in bulk removal", async () => {
  const call = client({
    workspace: { networks: { local: { created: () => true } } },
    manageNode(input) {
      assert.equal(input.action, "cleanup-preview");
      return { stdout: JSON.stringify({ hosts: [{ nodes: ["alice"] }] }) };
    },
  });
  assert.equal(
    (await call("node-manager", '{"action":"deploy","network":"local"}'))
      .status,
    409,
  );
  assert.equal(
    (await call("node-manager", '{"action":"cleanup-preview"}')).status,
    409,
  );
});
