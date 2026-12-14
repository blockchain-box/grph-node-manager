import fs from "node:fs";
import { gzipSync } from "node:zlib";
import {
  snapshot,
  sha,
  signingPaths,
  validateSigning,
} from "./signing-files.mjs";
import { join } from "node:path";
import {
  existsSync,
  writeFileSync,
  renameSync,
  lstatSync,
  readFileSync,
  realpathSync,
  readdirSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";

// Use the same nonblocking advisory locks as the signed launcher, including
// when RPC is down or a different console started the process.
export async function stoppedHomes(dir, homes, work, bundle = "grph") {
  const locks = [];
  try {
    for (const home of homes) {
      const file = home + ".run-lock";

      const program = join(dir, bundle, "bin/grph-network");
      for (const path of existsSync(file) ? [file, program] : [program]) {
        const stat = lstatSync(path);
        if (
          !stat.isFile() ||
          stat.uid !== process.getuid() ||
          stat.nlink !== 1 ||
          realpathSync(path) !==
            join(realpathSync(dir), path.slice(dir.length + 1))
        )
          throw Error("Check node file ownership and symbolic links.");
      }
      const child = spawn(
        program,
        [
          "lock",
          file,
          process.execPath,
          "-e",
          'process.stdout.write("ready");process.stdin.resume()',
        ],
        { stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH } },
      );
      locks.push(child);
      child.stdin.on("error", () => {});
      const ok = await Promise.race([
        once(child.stdout, "data").then(([b]) => String(b) === "ready"),
        once(child, "close").then(() => false),
      ]);
      if (!ok) throw Error("Node home is in use. Stop the node and try again.");
    }
    return await work();
  } finally {
    for (const child of locks) child.stdin.end();
  }
}

export async function remoteRemoval(
  root,
  input,
  { inspectLocal, removeLocal },
  emit,
) {
  const { network, digest, member, ids, fingerprint } = input;
  if (!["local", "dev", "test", "main"].includes(network))
    throw Error("Invalid network.");
  const dir = join(root, network === "dev" ? "devnet" : "profiles/" + network);
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  if (input.action === "inspectRemoval" && !existsSync(root))
    return { absent: true };
  await inspectLocal(root, true);
  const data = read(join(dir, "network.json"));
  if (data.digest !== digest || (data.network ?? "dev") !== network)
    throw Error("GRPH workspace mismatch.");
  const followers = join(dir, "followers");
  const entries = existsSync(followers) ? readdirSync(followers) : [];
  const homes = [];
  if (member) {
    if (
      !/^[a-z][a-z0-9-]{0,30}$/.test(member) ||
      entries.length !== 1 ||
      entries[0] !== member ||
      read(join(followers, member, "node.json")).id !== ids[0]
    )
      throw Error("GRPH remote member mismatch.");
    homes.push(join(followers, member, "home"));
  } else {
    if (
      entries.length ||
      data.validators.length !== ids.length ||
      data.validators.some(
        (v, i) => v.id !== ids[i] || !/^[a-z][a-z0-9-]{0,30}$/.test(v.name),
      )
    )
      throw Error("GRPH remote founders mismatch.");
    for (const v of data.validators)
      homes.push(join(dir, "validator-" + v.name));
  }
  if (input.onlyPeer) {
    if (
      input.action !== "inspectRemoval" ||
      member ||
      !ids.includes(input.onlyPeer)
    )
      throw Error("GRPH unexpected backup selection.");
    const index = ids.indexOf(input.onlyPeer);
    homes.splice(0, homes.length, homes[index]);
  }
  if (homes.some((home) => !lstatSync(home).isDirectory()))
    throw Error("GRPH unexpected remote home.");
  if (input.action === "installSigner") {
    if (
      !member ||
      ids.length !== 1 ||
      read(join(followers, member, "node.json")).role !== "validator"
    )
      throw Error("GRPH validator destination mismatch.");
    return installSigner(dir, homes[0], input);
  }
  return stoppedHomes(dir, homes, async () => {
    const plan = await inspectLocal(root, true);
    const signing =
      input.backup === false
        ? undefined
        : homes.map((h, i) =>
            snapshot(
              h,
              digest,
              !member &&
                !!data.validators[
                  input.onlyPeer ? ids.indexOf(input.onlyPeer) : i
                ].socket,
            ),
          );
    const binding = sha(JSON.stringify([plan.fingerprint, signing]));
    if (input.action === "erase") {
      if (!fingerprint || fingerprint !== binding)
        throw Error("GRPH workspace changed. Review removal again.");
      await removeLocal(plan);
      return { removed: true };
    }
    if (input.whole && input.backup !== false)
      for (const [i, h] of homes.entries())
        for (const part of homeChunks(h, input.onlyPeer ?? ids[i]))
          await emit(part);
    return { fingerprint: binding, signing };
  });
}

// Called only after the replacement caught up with a disposable consensus key.
// Install the high-water mark first. Never overwrite an active signer's state.
export function verifyRestoredState(current, expected) {
  if (
    current.address !== expected.address ||
    BigInt(current.height) < BigInt(expected.height) ||
    (current.height === expected.height &&
      (current.round < expected.round ||
        (current.round === expected.round && current.step < expected.step)))
  )
    throw Error(
      "GRPH validator identity changed or signing state is older than its Vault backup. Start refused.",
    );
}

export async function installSigner(
  dir,
  home,
  { ids, digest, chain, address, temporary, files, verifyOnly },
) {
  return stoppedHomes(dir, [home], async () => {
    const initial = snapshot(home, digest);
    const current = validateSigning(initial, ids[0], chain);
    if (verifyOnly) {
      verifyRestoredState(current, verifyOnly);
      return { verified: true };
    }
    const desired = validateSigning([...files, initial[2]], ids[0], chain);
    if (
      current.address !== temporary ||
      current.height !== "0" ||
      desired.address !== address ||
      address === temporary
    )
      throw Error("GRPH signer identity or state changed. Activation refused.");
    for (const i of [1, 0]) {
      const dest = join(home, signingPaths[i]);
      writeFileSync(dest + ".restore", files[i], {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
      renameSync(dest + ".restore", dest);
    }
    const actual = snapshot(home, digest);
    if (
      actual[0] !== files[0] ||
      actual[1] !== files[1] ||
      actual[2] !== initial[2]
    )
      throw Error("GRPH signer readback failed.");
    return { installed: true };
  });
}

// Stream only stopped node homes, never binaries, transient TLS files or logs.
// Each SSH message is bounded independently of the size of the ledger.
export function* homeChunks(home, peer) {
  const { openSync, closeSync, readSync, fstatSync, constants } = fs;
  function* visit(name) {
    const path = join(home, name);
    const stat = lstatSync(path);
    if (
      stat.uid !== process.getuid() ||
      stat.isSymbolicLink() ||
      realpathSync(path) !== join(realpathSync(home), name)
    )
      throw Error("GRPH unsafe network backup path.");
    if (stat.isDirectory()) {
      yield { peer, name, dir: true };
      for (const entry of readdirSync(path).sort())
        yield* visit(name + "/" + entry);
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1)
      throw Error("GRPH unsupported network backup file.");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const start = fstatSync(fd);
      if (start.ino !== stat.ino || start.size !== stat.size)
        throw Error("GRPH file changed during backup.");
      let offset = 0;
      do {
        const size = Math.min(262144, stat.size - offset);
        const buffer = Buffer.alloc(size);
        if (readSync(fd, buffer, 0, size, offset) !== size)
          throw Error("GRPH incomplete backup read.");
        yield {
          peer,
          name,
          offset,
          size: stat.size,
          bytes: gzipSync(buffer, { level: 1 }).toString("base64"),
        };
        offset += size;
      } while (offset < stat.size);
    } finally {
      closeSync(fd);
    }
  }
  for (const name of ["config", "data", ".node-role", ".stage-managed"])
    if (existsSync(join(home, name))) yield* visit(name);
  yield { peer, end: true };
}
