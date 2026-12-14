import fs from "node:fs";
import { join } from "node:path";
import { sha } from "./signing-files.mjs";

// A deleted backup must never make an older signer eligible again. Retain
// only its public identity, signing position and a hash of the state file.
function remember(data, signer, retiredAt) {
  const { chain, address, digest, height, round, step, created } = signer;
  (data.signingHistory ??= []).push({
    chain,
    address,
    digest,
    height,
    round,
    step,
    created,
    stateHash: sha(signer.files[1]),
    retiredAt:
      retiredAt || (signer.assigned && (signer.assigned.at || created)),
  });
}

function chunks(full) {
  return Object.values(full?.homes ?? {}).flatMap((rows) =>
    rows.map((r) => r.blob).filter(Boolean),
  );
}

export function backupCatalog(data, networks) {
  const copies = [];
  const busy =
    data.pendingRemoval?.length ||
    Object.keys(data.pendingNetworks ?? {}).length;
  const pending = busy
    ? "Finish the pending network removal first."
    : undefined;
  for (const entry of [...(data.snapshots ?? []), ...(data.archives ?? [])]) {
    if (!entry.full) continue;
    const { id, created, digest, external } = entry.full;
    copies.push({
      id,
      network: entry.network,
      created,
      digest,
      external: !!external,
      kind: entry.node ? "Node" : "Network",
      name: entry.node,
      reason: pending,
    });
  }
  for (const r of data.recoveries ?? []) {
    const linked = data.archives?.find((a) => a.full?.signers.includes(r.id));
    const reason =
      pending ||
      (!r.ready
        ? "Removal is incomplete. Finish it before deleting this backup."
        : linked
          ? "Required by the " +
            linked.network +
            " network backup from " +
            linked.full.created +
            ". Remove that backup first."
          : r.assigned && (networks[r.network]?.created() || data[r.network])
            ? "Assigned to " +
              r.assigned.name +
              " on " +
              r.network +
              ". This profile needs the assignment to start."
            : undefined);
    copies.push({
      kind: "Validator",
      name: r.name,
      id: r.id,
      network: r.network,
      created: r.created,
      digest: r.digest,
      reason,
    });
  }
  return copies;
}

export function detachBackup(data, networks, input, folder) {
  const matches = backupCatalog(data, networks).filter(
    (c) => c.id === input.id,
  );
  if (
    typeof input.id !== "string" ||
    !input.id ||
    matches.length !== 1 ||
    input.approved !== true ||
    input.confirmation !== "REMOVE " + input.id.slice(0, 8)
  )
    throw Error("Select one backup and confirm its removal.");
  if (matches[0].reason) throw Error(matches[0].reason);
  const snapshot = data.snapshots?.find((c) => c.full.id === input.id);
  const archive = data.archives?.find((c) => c.full?.id === input.id);
  const discarded = chunks((snapshot ?? archive)?.full);
  if (snapshot) {
    for (const s of snapshot.signers) remember(data, s, snapshot.full.restored);
    data.snapshots = data.snapshots.filter((x) => x !== snapshot);
  } else if (archive) {
    // Archived credentials and independent validator backups have separate lifetimes.
    delete archive.full;
  } else {
    const r = data.recoveries.find((x) => x.id === input.id);
    remember(data, r);
    data.recoveries = data.recoveries.filter((x) => x !== r);
    if (
      data.recoveryGenesis &&
      !data.recoveries.some((x) => x.digest === r.digest)
    )
      delete data.recoveryGenesis[r.digest];
  }
  const retained = new Set(
    [...(data.snapshots ?? []), ...(data.archives ?? [])].flatMap((c) =>
      chunks(c.full),
    ),
  );
  for (const full of Object.values(data.pendingNetworks ?? {}))
    for (const id of chunks(full)) retained.add(id);
  const obsolete = [...new Set(discarded)].filter((id) => !retained.has(id));
  // Run only after the new Vault has been committed. Never remove an entire
  // directory or resolve paths provided by the browser.
  return () => {
    if (!obsolete.length) return true;
    try {
      const dir = join(folder, "network-data");
      const stat = fs.lstatSync(dir);
      if (
        !stat.isDirectory() ||
        stat.uid !== process.getuid() ||
        stat.mode & 0o077
      )
        return false;
      for (const id of obsolete) {
        if (!/^[a-f0-9]{64}$/.test(id)) return false;
        const file = join(dir, id);
        const entry = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!entry) continue;
        if (
          !entry.isFile() ||
          entry.size > 300000 ||
          sha(fs.readFileSync(file)) !== id
        )
          return false;
        fs.unlinkSync(file);
      }
      return true;
    } catch {
      return false;
    }
  };
}
