import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { executeTarget, verifyInstance } from "../dist/targets.js";

test("home and local deployment stay in process and omit transport settings", async () => {
  for (const target of [undefined, {type:"home"}, {type:"local"}]) {
    const result = await executeTarget(target, {target, action:"status"}, async request => {
      assert.deepEqual(request, {action:"status"});
      return {stdout:"ready", stderr:""};
    });
    assert.equal(result.stdout, "ready");
  }
});

test("reject unsafe SSH arguments and unsupported providers before making a connection", async () => {
  const valid = { type: "ssh", user: "node", host: "server.test" };
  for (const override of [
    { type:"unknown" }, { type:"cloud", provider:"unknown" },
    { host:"-oProxyCommand=test" }, { host:"a;id" }, { host:"a.b\n" },
    { user:"a@b" }, { port:"22" }, { port:0 }, { port:65536 },
    { knownHosts:"/etc/ssh/%h" }, { identityFile:"../keys" }
  ]) {
    await assert.rejects(executeTarget({...valid,...override}, {}, assert.fail),
      /Invalid|Unsupported|Enter an SSH|SSH files/);
  }
  await assert.rejects(executeTarget(null, {}, assert.fail), /Invalid deployment target/);
});

test("cloud targets verify instance identity and require AWS session token", async () => {
  const paths = {
    aws: "/latest/meta-data/instance-id",
    gcp: "/computeMetadata/v1/instance/id",
    azure: "/metadata/instance/compute?api-version=2021-02-01",
    hetzner: "/hetzner/v1/metadata/instance-id",
    digitalocean: "/metadata/v1/id"
  };
  for (const [provider, path] of Object.entries(paths)) {
    const fetch = async (url, options) => {
      assert.equal(options.redirect, "error");
      if (url.endsWith("/latest/api/token")) {
        assert.equal(options.method, "PUT");
        return new Response("proof");
      }
      assert.equal(url, "http://169.254.169.254" + path);
      if (provider === "aws") assert.equal(options.headers["X-aws-ec2-metadata-token"], "proof");
      if (provider === "gcp") assert.equal(options.headers["Metadata-Flavor"], "Google");
      if (provider === "azure") assert.equal(options.headers.Metadata, "true");
      return new Response(provider === "azure" ? '{"vmId":"123"}' : "123\n");
    };
    await verifyInstance(provider, "123", fetch);
    await assert.rejects(verifyInstance(provider, "456", fetch), /does not match/);
  }
});

test("SSH executes the transferred worker with strict trust, JSON data and no operator key", {
  skip: process.platform === "win32",
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),"grph-test-"));
  const previous = process.env.PATH;
  t.after(async () => {
    process.env.PATH = previous;
    await rm(dir, {recursive:true, force:true});
  });
  const put = (name, data) => writeFile(join(dir,name), data, {mode:0o700});
  await put("package.json", '{"type":"module"}');
  await put("manager.js", 'export async function runNode(req) {return { stdout: JSON.stringify(req), stderr: "" }}');
  await put("manifest.js", "");
  await put("cleanup-host.js", "export function cleanupHost(op){ return op; }");
  await copyFile(new URL("../dist/targets.js",import.meta.url), join(dir,"targets.js"));
  await put("ssh", `#!/bin/sh
for arg in "$@"; do
  printf '%s\\n' "$arg" >> "$(dirname "$0")/args"
done
exec sh -c "$arg"
`);
  process.env.PATH = dir + ":" + previous;
  const worker = await import(pathToFileURL(join(dir,"targets.js")));
  const target = {type:"cloud",provider:"gcp", user:"grph", host:"2001:db8::1",port:2222,identityFile:"/keys/operator"};
  const request = {action:"status", name:"node ' \${SHELL} / $(id)"};
  request.peerTls = {ca:"/ca",cert:"/cert",key:"/key",tunnelTlsName:"host.test"};
  request.rpcTls = {cert:"/rpc.pem",key:"/rpc.key"};
  request.transport = {endpoint:"sentry",identity:"/id",policy:"/policy",homeNodeId:"a".repeat(40)};
  const result = await worker.executeTarget(target,{...request,target,cloudToken:"private",
    peerTls:{...request.peerTls,token:"must never cross SSH"}}, assert.fail);
  assert.deepEqual(JSON.parse(result.stdout), request);
  const cleanup = {scope:"node",network:"dev",name:"demo"};
  assert.deepEqual(await worker.inspectOrRemove(target,cleanup),cleanup);
  const args = await readFile(join(dir,"args"),"utf8");
  assert.match(args,/StrictHostKeyChecking=yes/);
  assert.match(args,/ForwardAgent=no/);
  assert.match(args,/IdentitiesOnly=yes/);
  assert.match(args,/2222\n-l\ngrph\n2001:db8::1/);
  assert.ok(!args.includes(request.name));
});
