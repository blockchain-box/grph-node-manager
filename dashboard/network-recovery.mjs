import { join } from "node:path";
import fs from "node:fs";
import {
  randomUUID,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} from "node:crypto";
import { gunzipSync } from "node:zlib";
import {
  ownedFile,
  sha,
  signingPaths,
  snapshot,
  validateSigning,
} from "./signing-files.mjs";
import {
  recoveryList,
  archiveSigner,
  newer,
  obsoleteSigner,
} from "./validator-recovery.mjs";

const write = (file, bytes) =>
  fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600, flush: true });
const mkdir = (path) => fs.mkdirSync(path, { mode: 0o700 });
function storage(folder) {
  const path = join(folder, "network-data");
  fs.mkdirSync(path, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error("Check Vault network-data folder permissions.");
  return path;
}

// Keep small networks portable inside vault.enc. Large databases spill into
// authenticated encrypted chunks whose unique keys live only in the Vault.
export function networkBackup(folder, dir, data, network, vault) {
  const record = JSON.parse(ownedFile(dir, "network.json"));
  if (record.digest !== data.digest) throw Error("Network changed.");
  const members = data.nodes.map((n) =>
    JSON.parse(ownedFile(dir, "followers/" + n.name + "/node.json")),
  );
  return createArchive(folder, network, record, members, vault);
}

export function createArchive(folder, network, record, members, vault) {
  const data = record;
  const original = [...record.validators, ...members];
  const peers = original.map((n) => n.id);
  if (
    new Set(peers).size !== peers.length ||
    peers.some((x) => !/^[a-f0-9]{40}$/.test(x))
  )
    throw Error("Check network identities.");
  const previous = vault.pendingNetworks?.[network];
  const copy = {
    id: randomUUID(),
    network,
    digest: data.digest,
    record,
    members,
    homes: {},
    bytes: 0,
    created: new Date().toISOString(),
  };
  const finished = new Set();
  function add(part) {
    const { peer, ...entry } = part;
    if (!peers.includes(peer) || finished.has(peer))
      throw Error("Unexpected network backup data.");
    const list = (copy.homes[peer] ??= []);
    if (entry.end) {
      finished.add(peer);
      return;
    }
    if (entry.bytes) {
      copy.bytes += entry.bytes.length;
      if (copy.bytes > 8 * 1024 * 1024) {
        const key = randomBytes(32),
          nonce = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, nonce);
        const blob = Buffer.concat([
          nonce,
          cipher.update(Buffer.from(entry.bytes, "base64")),
          cipher.final(),
          cipher.getAuthTag(),
        ]);
        entry.blob = sha(blob);
        entry.key = key.toString("base64");
        write(join(storage(folder), entry.blob), blob);
        delete entry.bytes;
        copy.external = true;
      }
    }
    list.push(entry);
  }
  function resume(peer) {
    if (previous?.digest !== data.digest || !previous.homes[peer])
      throw Error("Missing verified VM chain data.");
    copy.homes[peer] = previous.homes[peer];
    copy.external ||= previous.external;
    finished.add(peer);
  }
  function finish(backups, genesis) {
    if (finished.size !== peers.length)
      throw Error("Incomplete network backup. No nodes removed.");
    copy.signers = backups.map((b) => b.id);
    copy.genesis = genesis;
    (vault.pendingNetworks ??= {})[network] = copy;
  }
  return { add, resume, finish, copy };
}

function unpack(folder, entry) {
  let bytes;
  if (entry.blob) {
    if (!/^[a-f0-9]{64}$/.test(entry.blob))
      throw Error("Invalid network chunk.");
    const path = join(storage(folder), entry.blob);
    const stat = fs.lstatSync(path);
    if (!stat.isFile() || stat.size > 300000)
      throw Error("Unsafe network chunk.");
    const blob = fs.readFileSync(path);
    if (sha(blob) !== entry.blob)
      throw Error("Encrypted network chunk changed.");
    const d = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(entry.key, "base64"),
      blob.subarray(0, 12),
    );
    d.setAuthTag(blob.subarray(-16));
    bytes = Buffer.concat([d.update(blob.subarray(12, -16)), d.final()]);
  } else bytes = Buffer.from(entry.bytes, "base64");
  return gunzipSync(bytes, { maxOutputLength: 262144 });
}

export function verifyNetwork(folder, copy, vault, dir, single = false) {
  if (
    !copy ||
    sha(copy.genesis) !== copy.digest ||
    copy.record.digest !== copy.digest
  )
    throw Error("Missing or incorrect network archive.");
  const signers = copy.signers.map((id) =>
    vault.recoveries?.find((x) => x.id === id),
  );
  for (const node of [...copy.record.validators, ...copy.members]) {
    const founder = copy.record.validators.includes(node);
    if (
      !(
        single ? /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/ : /^[a-z][a-z0-9-]{0,30}$/
      ).test(node.name)
    )
      throw Error("Invalid saved node name.");
    const base = single
      ? dir
      : dir &&
        (founder
          ? join(dir, "validator-" + node.name)
          : join(dir, "followers", node.name, "home"));
    if (base) fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const hashes = new Map();
    let active;
    for (const entry of copy.homes[node.id]) {
      const { name, offset, size } = entry;
      if (
        typeof name !== "string" ||
        !["config", "data", ".node-role", ".stage-managed"].includes(
          name.split("/")[0],
        ) ||
        name
          .split("/")
          .some(
            (part) =>
              !part || part === "." || part === ".." || part.includes("\\"),
          ) ||
        hashes.has(name)
      )
        throw Error("Unsafe or duplicate chain archive path.");
      const path = base && join(base, name);
      if (entry.dir) {
        if (active) throw Error("Incomplete chain file.");
        if (path) mkdir(path);
        hashes.set(name, null);
        continue;
      }
      if (!active)
        active = { name, size, offset: 0, hash: createHash("sha256") };
      if (
        active.name !== name ||
        active.offset !== offset ||
        active.size !== size ||
        !Number.isSafeInteger(size)
      )
        throw Error("Invalid archive sequence.");
      const bytes = unpack(folder, entry);
      active.hash.update(bytes);
      active.offset += bytes.length;
      if (path)
        fs.writeFileSync(path, bytes, {
          flag: offset ? "a" : "wx",
          mode: 0o600,
          flush: true,
        });
      if (active.offset === size) {
        hashes.set(name, active.hash.digest("hex"));
        active = null;
      }
    }
    const signer = signers.find((x) => x.peer === node.id);
    if (
      active ||
      hashes.get("config/genesis.json") !== copy.digest ||
      !hashes.get("config/node_key.json") ||
      !hashes.get("config/config.toml")
    )
      throw Error("Missing node files. Network recovery blocked.");
    if (signer) {
      if (
        signingPaths.some(
          (name, i) => hashes.get(name) !== sha(signer.files[i]),
        )
      )
        throw Error("Validator archive differs from Vault.");
      validateSigning(signer.files, node.id, signer.chain);
    } else if (copy.network !== "main") throw Error("Missing saved signer.");
    if (
      (signer && signer.height !== "0") ||
      [...hashes.keys()].some((n) => n.startsWith("data/blockstore.db/"))
    ) {
      for (const db of ["application", "state", "blockstore"])
        if (!hashes.get("data/" + db + ".db/CURRENT"))
          throw Error("Missing " + db + " database. Network recovery blocked.");
    }
    if (base) {
      snapshot(base, copy.digest, !!node.socket);
      if (!founder && !single) {
        const saved = { ...node };
        delete saved.remote;
        if (saved.role === "validator" && signer)
          saved.recovery = {
            id: signer.id,
            address: signer.address,
            pending: false,
          };
        write(join(base, "..", "node.json"), JSON.stringify(saved));
      }
    }
  }
}

// Do not attach live snapshots to the active signer assignments. Import the
// selected identities only after checking that no newer state is known.
export function currentCopy(vault, entry) {
  const { full, signers } = entry;
  if (full.restored || signers.some((s) => obsoleteSigner(vault, s)))
    return false;
  const known = [
    ...(vault.recoveries ?? []),
    ...(vault.snapshots ?? []).flatMap((x) => x.signers),
  ];
  return !signers.some((s) =>
    known.some(
      (x) =>
        x.chain === s.chain &&
        x.address === s.address &&
        (newer(x, s) ||
          x.digest !== s.digest ||
          (!newer(s, x) && x.files[1] !== s.files[1]) ||
          (x.assigned && (x.assigned.at ?? x.created) >= s.created)),
    ),
  );
}
export function networkChoices(vault, network, history = false) {
  const available = new Set(
    recoveryList(vault)
      .filter((x) => x.available)
      .map((x) => x.id),
  );
  return [
    ...(vault.archives ?? []),
    ...(vault.snapshots ?? []).filter(
      (a) => !a.node && (history || currentCopy(vault, a)),
    ),
  ]
    .filter(
      (a) =>
        a.network === network &&
        a.full &&
        (history ||
          (!a.full.restored &&
            (a.signers || a.full.signers.every((id) => available.has(id))))),
    )
    .map(({ full: c, signers }) => ({
      superseded:
        !!c.restored ||
        (signers
          ? !currentCopy(vault, { full: c, signers })
          : !c.signers.every((id) => available.has(id))),
      manual: !!signers,
      id: c.id,
      digest: c.digest,
      created: c.created,
      version: c.record.version,
      founders: c.record.validators.map((x) => x.name),
      members: c.members.length,
      external: !!c.external,
      remote: !!c.record.remote || c.members.some((x) => x.remote),
    }));
}

export async function restoreNetwork(
  {
    folder,
    dir,
    network,
    chain,
    unlock,
    save,
    releaseFiles,
    installBundle,
    record,
    followers,
    founders,
  },
  input,
) {
  const vault = unlock(input.password);
  const manual = vault.snapshots?.find(
    (a) => !a.node && a.full.id === input.id && a.network === network,
  );
  if (
    (vault[network] && vault[network].digest !== manual?.full.digest) ||
    fs.existsSync(dir)
  )
    throw Error(
      "Restore requires an empty network profile. Existing files are protected.",
    );
  const choice = networkChoices(vault, network).find((c) => c.id === input.id);
  if (
    !choice ||
    input.digest !== choice.digest ||
    input.confirmation !== "RESTORE " + network ||
    input.approved !== true ||
    (network === "main" && input.externalBackup !== true)
  )
    throw Error(
      "Choose the latest matching backup and confirm all other copies are retired.",
    );
  const archive =
    manual ?? vault.archives.find((a) => a.full?.id === choice.id);
  const copy = archive.full;
  if (manual) {
    if (
      (vault.recoveries ?? []).some(
        (r) =>
          manual.signers.some(
            (s) => s.chain === r.chain && s.address === r.address,
          ) && fs.existsSync(join(folder, "recovery", r.id)),
      )
    )
      throw Error("A separate signer copy exists.");
    const imported = manual.signers.map((s) =>
      archiveSigner(
        vault,
        { network, digest: copy.digest, genesis: copy.genesis },
        { id: s.peer, name: s.name, role: s.role },
        s.files,
      ),
    );
    copy.signers = imported.map((s) => s.id);
    imported.forEach((s) => (s.ready = true));
  }
  const {
    m,
    artifact,
    archive: release,
  } = releaseFiles(archive.credentials.envelope);
  if (m.version !== copy.record.version)
    throw Error(
      "Select the original signed release " +
        copy.record.version +
        " before restoring.",
    );
  if (
    JSON.parse(copy.genesis).chain_id !== chain ||
    archive.credentials.digest !== choice.digest
  )
    throw Error("Network and genesis do not match.");
  founders(choice.founders, network);
  const data = structuredClone(copy.record);
  data.restoredFrom = copy.id;
  delete data.remote;
  const signers = copy.signers.map((id) =>
    vault.recoveries.find((x) => x.id === id),
  );
  for (const node of data.validators)
    node.recoveryId = signers.find((x) => x.peer === node.id)?.id;
  for (const signer of signers)
    if (fs.existsSync(join(folder, "recovery", signer.id)))
      throw Error(
        "A separate signer copy exists in the recovery folder. Retire that copy before restoring.",
      );
  fs.mkdirSync(join(dir, ".."), { recursive: true, mode: 0o700 });
  mkdir(dir);
  try {
    await installBundle(data.validators, artifact, release);
    mkdir(join(dir, "export"));
    write(join(dir, "export/genesis.json"), copy.genesis);
    verifyNetwork(folder, copy, vault, dir);
    if (followers.entries(data).length !== copy.members.length)
      throw Error("Incomplete node inventory.");
    write(join(dir, "network.json"), JSON.stringify(data));
    record();
    for (const node of data.validators)
      node.recoveryId = signers.find((x) => x.peer === node.id)?.id;
    for (const signer of signers)
      signer.assigned = { peer: signer.peer, name: signer.name };
    copy.restored = new Date().toISOString();
    vault[network] = structuredClone(archive.credentials);
    save(vault, input.password);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
