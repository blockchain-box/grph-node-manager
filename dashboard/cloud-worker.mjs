// Fixed OpenSSH command executed by Node on the selected Linux VM.
import {
  fstatSync,
  readSync,
  openSync,
  closeSync,
  writeSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { sample } from "./node-resources.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer, createConnection } from "node:net";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
process.umask(0o077);
const reply = (result) =>
  process.stdout.write(JSON.stringify({ result }) + "\n");
function receive(size) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(0, bytes, offset, size - offset, null);
    if (!count) throw Error("Incomplete transfer");
    offset += count;
  }
  return bytes;
}
const relays = [];
async function relay({ id, path }) {
  const server = createServer((client) => {
    const socket = createConnection(path);
    socket.on("error", () => client.destroy());
    client.on("error", () => socket.destroy());
    client.on("close", () => socket.destroy());
    socket.on("close", () => client.destroy());
    client.pipe(socket).pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  relays.push({ server, path });
  return id + "@127.0.0.1:" + server.address().port;
}
async function main() {
  const input = JSON.parse(receive(receive(4).readUInt32BE()));
  const { action, network, workspace } = input;
  const platform =
    process.platform + "-" + (process.arch === "x64" ? "amd64" : process.arch);
  if (
    process.platform !== "linux" ||
    process.getuid() === 0 ||
    parseInt(process.versions.node) < 22
  )
    throw Error("GRPH requires a non-root Linux user and Node.js 22 or later.");
  const [major, minor] = String(
    process.report.getReport().header.glibcVersionRuntime || "0.0",
  )
    .split(".")
    .map(Number);
  if (major < 2 || (major === 2 && minor < 38))
    throw Error(
      "GRPH requires glibc 2.38 or later. Try Ubuntu 24.04 or Debian 13.",
    );
  if (action === "check") {
    try {
      execFileSync("sh", [
        "-c",
        'for b in bash openssl jq tar curl; do command -v "$b" || exit 1; done',
      ]);
    } catch {
      throw Error("GRPH needs bash, openssl, jq, tar and curl on the server.");
    }
    return reply({ platform });
  }
  if (!/^[a-f0-9-]{36}$/.test(workspace)) throw Error("Invalid workspace.");
  const root = join(homedir(), ".grph-hosts", workspace);
  if (
    action === "erase" ||
    action === "inspectRemoval" ||
    action === "installSigner"
  ) {
    const { remoteRemoval } = await import("./removal-guard.mjs");
    return reply(
      await remoteRemoval(
        root,
        input,
        await import("./local-reset.js"),
        async (part) => {
          if (!process.stdout.write(JSON.stringify({ part }) + "\n"))
            await once(process.stdout, "drain");
        },
      ),
    );
  }
  const installing = action !== "run" && action !== "nodeLogs";
  if (installing) {
    mkdirSync(join(homedir(), ".grph-hosts"), { recursive: true });
    if (input.platform !== platform || existsSync(root))
      throw Error("GRPH server identity or installation changed.");
    mkdirSync(root);
  }
  const release = join(root, "registry/public/local");
  try {
    if (installing) {
      mkdirSync(release, { recursive: true });
      for (const [name, source] of Object.entries(input.files))
        writeFileSync(join(root, name), source, { flag: "wx" });
      writeFileSync(join(root, "registry/local.pub"), input.pem);
      writeFileSync(join(release, "active.json"), input.manifest);
      const fd = openSync(join(release, input.sha + ".tar.gz"), "wx");
      try {
        let left = input.bytes;
        while (left > 0) {
          const chunk = receive(Math.min(left, 65536));
          let offset = 0;
          while (offset < chunk.length) offset += writeSync(fd, chunk, offset);
          left -= chunk.length;
        }
      } finally {
        closeSync(fd);
      }
    }
    const load = (name) => import(pathToFileURL(join(root, name)).href);
    // Older VM homes contain a launcher without service controls. Load the
    // current controller for this run without modifying the installed release.
    async function controller() {
      if (installing) return load("network-profile.mjs");
      const dir = mkdtempSync(join(root, ".controller-"));
      try {
        for (const name of [
          "network-profile.mjs",
          "profile-nodes.mjs",
          "node-services.mjs",
          "node-logs.mjs",
        ])
          writeFileSync(join(dir, name), input.files[name], { flag: "wx" });
        return await import(
          pathToFileURL(join(dir, "network-profile.mjs")).href
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const { networkProfile } = await controller();
    const { verifyManifest } = await load("manifest.mjs");
    const vault = {};
    const profile = networkProfile({
      network,
      folder: root,
      registry: join(root, "registry"),
      verifyManifest,
      participantJoins: input.participantJoins === true,
      assembleNetwork: action === "assemble" ? (await load("assemble-network.mjs")).assembleNetwork : undefined,
      unlock: () => vault,
      save: () => {},
    });
    if (action === "nodeLogs") return reply(await profile.act(input));
    if (action === "assemble") {
      const data = await profile.act({
        action,
        names: input.names,
        operators: input.operators,
        confirmation: input.confirmation,
        approved: true,
      });
      return reply({
        validators: data.validators,
        genesis: profile.publicGenesis().text,
        owners: vault[network].owners,
      });
    }
    if (action === "join") {
      const id = await profile.installMember(
        input.data,
        input.member,
        input.genesis,
      );
      return reply({ id });
    }
    const peers = await Promise.all(input.bridges.map(relay));
    const child = await profile.runPrepared(input, peers);
    const stop = () => child.kill("SIGTERM");
    process.on("SIGHUP", stop);
    process.on("SIGTERM", stop);
    process.stdin.once("end", stop);
    process.stdin.resume();
    child.once("close", (code) => {
      for (const { server, path } of relays) {
        server.close();
        rmSync(path, { force: true });
      }
      // Report only a classification. Logs and key material stay on the VM.
      if (code && child.launchLog && existsSync(child.launchLog)) {
        const fd = openSync(child.launchLog, "r");
        try {
          const end = fstatSync(fd).size;
          const tail = Buffer.alloc(Math.min(end, 2048));
          readSync(fd, tail, 0, tail.length, end - tail.length);
          if (/bind: address already in use/i.test(tail.toString()))
            process.exitCode = 98;
        } finally {
          closeSync(fd);
        }
      }
      process.exit(process.exitCode ?? 0);
    });
    reply({ ready: true });
    if (child.launchLog) {
      const measure = async () => {
        const metrics = await sample(join(child.launchLog, ".."), child.pid);
        if (!process.stdout.writableNeedDrain)
          process.stdout.write(JSON.stringify({ metrics }) + "\n");
      };
      setTimeout(measure, 2500).unref();
      setInterval(measure, 10000).unref();
    }
  } catch (e) {
    if (installing) rmSync(root, { recursive: true, force: true });
    throw e;
  } finally {
    if (installing)
      rmSync(join(root, "registry"), { recursive: true, force: true });
  }
}
main().catch((e) => {
  const reason = /^Port [0-9]+ is busy/.test(e.message)
    ? "GRPH server rejected startup. " + e.message
    : e.message?.startsWith("GRPH ")
      ? e.message
      : "GRPH could not complete the operation. Check the release, free ports, signer paths and disk space.";
  process.stdout.write(JSON.stringify({ error: reason }) + "\n", () =>
    process.exit(1),
  );
});
