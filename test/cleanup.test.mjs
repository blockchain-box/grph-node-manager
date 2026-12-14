import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { createNodeManager } from "../dist/index.js";

const preview = (scope, extra = {}) => ({
  action: "cleanup-preview",
  scope,
  targets: [{ type: "home" }],
  network: "dev",
  name: "demo",
  ...extra,
});
const approve = ({ ticket, phrase }, extra = {}) => ({
  action: "cleanup-apply",
  ticket,
  confirmation: phrase,
  ...extra,
});
const run = async (manage, request) =>
  JSON.parse((await manage(request)).stdout);
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "cleanup-test-"));
  const old = { ...process.env };
  const overrides = {
    HOME: temp,
    PATH: temp,
    HCLOUD_TOKEN: "dummy",
    DIGITALOCEAN_TOKEN: "dummy",
  };
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const key of Object.keys(overrides)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    rmSync(temp, { recursive: true, force: true });
  });
  assert.equal(homedir(), temp);
  const script = (file, body) =>
    writeFileSync(join(temp, file), "#!/bin/sh\n" + body, { mode: 0o700 });
  script("launchctl", 'echo "Could not find service" >&2; exit 1');
  script("systemctl", 'echo "LoadState=not-found"');
  function node(network = "dev", name = "demo", role = "validator") {
    const dir = join(temp, ".grph-nodes", network, name);
    for (const f of ["home/data/application.db", "home/config", "operator/bin"])
      mkdirSync(join(dir, f), { recursive: true });
    for (const f of [
      "home/.stage-managed",
      "home/joined-network",
      "home/config/node_key.json",
      "home/config/genesis.json",
      "home/config/priv_validator_key.json",
      "home/data/priv_validator_state.json",
    ])
      writeFileSync(join(dir, f), "{}");
    writeFileSync(
      join(dir, "home/config/config.toml"),
      "[statesync]\n# [test]\nenable = true\n[rpc]\nenable = true\n",
    );
    writeFileSync(
      join(dir, "node.json"),
      JSON.stringify({
        name,
        network,
        role,
        sync: "state",
        genesisSha256: createHash("sha256").update("{}").digest("hex"),
      }),
    );
    script(
      ".grph-nodes/" + network + "/" + name + "/operator/bin/grph-network",
      '[ "$1" = lock ] || exit 1\nshift 2\nexec "$@"',
    );
    return dir;
  }
  return { temp, node, script };
}
test("reset preserves validator identity and signing state and selects block replay", async (t) => {
  const dir = fixture(t).node();
  const manage = createNodeManager();
  const plan = await run(manage, preview("reset"));
  const db = join(dir, "home/data/application.db");
  assert.deepEqual(plan.hosts[0].nodes[0].paths, [db]);
  await assert.rejects(
    manage(approve(plan, { confirmation: "wrong" })),
    /exact/,
  );
  assert(existsSync(db));
  await manage(approve(plan));
  assert(!existsSync(db));
  for (const file of [
    "home/data/priv_validator_state.json",
    "home/config/node_key.json",
    "home/config/priv_validator_key.json",
  ])
    assert.equal(readFileSync(join(dir, file), "utf8"), "{}");
  assert.match(
    readFileSync(join(dir, "home/config/config.toml"), "utf8"),
    /enable = false\n\[rpc\]\nenable = true/,
  );
  assert.equal(JSON.parse(readFileSync(join(dir, "node.json"))).sync, "block");
  await assert.rejects(manage(approve(plan)), /expired/);
});
test("rejects key changes, missing validator exit and linked homes", async (t) => {
  const { node, temp } = fixture(t);
  const dir = node();
  const other = node("dev", "other");
  const manage = createNodeManager();
  let plan = await run(manage, preview("node"));
  await assert.rejects(manage(approve(plan)), /acknowledgements/);
  writeFileSync(join(dir, "home/config/node_key.json"), "changed");
  await assert.rejects(
    manage(approve(plan, { validatorExit: true })),
    /changed/,
  );
  assert(existsSync(dir));
  plan = await run(manage, preview("node"));
  await manage(approve(plan, { validatorExit: true }));
  assert(!existsSync(dir));
  assert(existsSync(other));
  symlinkSync(other, dir);
  await assert.rejects(manage(preview("node")), /unlinked/);
  await assert.rejects(
    manage(preview("node", { name: "../other" })),
    /Invalid/,
  );
  assert(existsSync(temp));
});
test("network and factory scopes recheck settings and leave unrelated files alone", async (t) => {
  const { node, temp } = fixture(t);
  const dev = node(),
    other = node("test");
  const file = join(temp, "settings.json"),
    keep = join(temp, "other");
  writeFileSync(file, "test");
  writeFileSync(keep, "keep");
  let cleared = false;
  const manage = createNodeManager({
    dashboardFiles: async () => [file],
    afterClear: () => {
      cleared = true;
    },
  });
  await manage(
    approve(await run(manage, preview("network")), { validatorExit: true }),
  );
  assert(!existsSync(dev));
  assert(existsSync(other));
  assert(existsSync(file));
  const request = preview("factory", { clearSettings: true });
  const old = await run(manage, request);
  writeFileSync(file, "changed");
  await assert.rejects(
    manage(approve(old, { validatorExit: true })),
    /changed/,
  );
  assert(existsSync(other));
  await manage(approve(await run(manage, request), { validatorExit: true }));
  assert(!existsSync(other));
  assert(!existsSync(file));
  assert(cleared);
  assert(existsSync(keep));
});
for (const provider of ["hetzner", "digitalocean"])
  test(
    provider + " checks ownership, attached disks and confirms VM deletion",
    async (t) => {
      const { script } = fixture(t);
      const inventory = {
        fingerprint: "a".repeat(64),
        nodes: [{ name: "demo", network: "dev", role: "rpc" }],
      };
      script(
        "ssh",
        // Drain the worker payload before replying so Linux cannot race the writer.
        "/bin/cat >/dev/null || exit 1\necho '" +
          JSON.stringify({ stdout: JSON.stringify(inventory), stderr: "" }) +
          "'",
      );
      const host = "192.0.2.1";
      let deleted = false,
        managed = false,
        disks = [1];
      const manage = createNodeManager({
        request: async (url, { method }) => {
          if (deleted) return new Response(null, { status: 404 });
          if (method === "DELETE") {
            deleted = true;
            return new Response(null, { status: 204 });
          }
          return Response.json({
            server: {
              id: 5,
              labels: { "grph-managed": String(managed) },
              volumes: disks,
              public_net: { ipv4: { ip: host } },
            },
            droplet: {
              id: 5,
              tags: managed ? ["grph-managed"] : [],
              volume_ids: disks,
              networks: { v4: [{ type: "public", ip_address: host }] },
            },
          });
        },
      });
      const req = preview("infrastructure", {
        targets: [
          { type: "cloud", host, user: "grph", instanceId: "5", provider },
        ],
      });
      await assert.rejects(manage(req), /ownership/);
      managed = true;
      await assert.rejects(manage(req), /volumes/);
      disks = [];
      const plan = await run(manage, req);
      await assert.rejects(manage(approve(plan)), /acknowledgements/);
      assert(!deleted);
      await manage(approve(plan, { dedicated: true }));
      assert(deleted);
    },
  );

test("network-only local reset checks nested changes, acknowledgements and bounded targets", async (t) => {
  const { temp, node } = fixture(t);
  const local = node("test", "old", "rpc");
  const other=node("main","old","rpc");
  const folder = join(temp, "genesis-draft"),
    key = join(folder, "key");
  const phrase = join(temp, "alchemy-recovery-phrase.txt");
  const outside = join(temp, "keep");
  mkdirSync(folder);
  writeFileSync(key, "initial");
  writeFileSync(outside, "safe");
  writeFileSync(phrase, "fixture phrase");
  symlinkSync(outside, join(folder, "link"));
  let locks = 0;
  const manage = createNodeManager({
    dashboardFiles: async (all) => {
      assert.equal(all, "staging");
      return [folder, phrase];
    },
    lockLocalReset: async () => {
      locks++;
      return () => locks--;
    },
  });
  const req = {
    action: "cleanup-preview",
    scope:"local-network", network:"test",
    targets: [{ type: "ssh", host: "invalid" }],
    paths: [outside],
  };
  const plan = await run(manage, req);
  assert.equal(plan.phrase,"RESET TEST PERMANENTLY");
  assert.deepEqual(plan.hosts[0].target, { type: "home" });
  assert(!JSON.stringify(plan).includes("fixture phrase"));
  const approved = { confirmLocalLoss: true, confirmRecovery: true };
  await assert.rejects(
    manage(approve(plan, { confirmLocalLoss: true })),
    /acknowledgements/,
  );
  await assert.rejects(
    manage(approve(plan, { confirmRecovery: true })),
    /acknowledgements/,
  );
  writeFileSync(key, "replaced");
  await assert.rejects(manage(approve(plan, approved)), /changed/);
  assert.equal(locks, 0);
  assert(existsSync(local));
  const next = await run(manage, {
    action: "cleanup-preview",
    scope:"local-network", network:"test",
  });
  await manage(approve(next, approved));
  assert.equal(locks, 0);
  for (const path of [local, folder, phrase]) assert(!existsSync(path));
  assert(existsSync(other));
  await assert.rejects(manage({action:"cleanup-preview",scope:"local-network"}),/Choose a network/);
  assert.equal(readFileSync(outside, "utf8"), "safe");
});
