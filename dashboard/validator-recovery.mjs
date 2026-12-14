import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { sha, signingPaths, validateSigning } from "./signing-files.mjs";

export function newer(a, b) {
  return (
    BigInt(a.height) > BigInt(b.height) ||
    (a.height === b.height &&
      (a.round > b.round || (a.round === b.round && a.step > b.step)))
  );
}
function same(a, b) {
  return a.chain === b.chain && a.address === b.address;
}
export function obsoleteSigner(vault, item) {
  return vault.signingHistory?.some(
    (old) =>
      same(old, item) &&
      (old.digest !== item.digest ||
        newer(old, item) ||
        (!newer(item, old) && old.stateHash !== sha(item.files[1])) ||
        (old.retiredAt && old.retiredAt >= item.created) ||
        (!newer(item, old) && old.created > item.created)),
  );
}
export function archiveSigner(
  vault,
  { network, digest, genesis },
  node,
  files,
) {
  if (sha(genesis) !== digest) throw Error("Recovery genesis mismatch.");
  const chain = JSON.parse(genesis).chain_id;
  if (typeof chain !== "string" || !chain)
    throw Error("Missing recovery chain ID.");
  const state = validateSigning(files, node.id, chain);
  const item = {
    id: randomUUID(),
    network,
    digest,
    chain,
    name: node.name,
    role: node.role ?? "validator",
    ...state,
    created: new Date().toISOString(),
    files,
  };
  if (obsoleteSigner(vault, item))
    throw Error("Conflicting validator history in Vault.");
  vault.recoveries ??= [];
  let retry;
  for (const old of vault.recoveries.filter((x) => same(x, item))) {
    if (
      old.digest !== digest ||
      newer(old, item) ||
      (!newer(item, old) && old.files[1] !== files[1])
    )
      throw Error(
        "Conflicting validator history in Vault. Keep the node stopped and check both copies.",
      );
    if (!old.ready && JSON.stringify(old.files) === JSON.stringify(files))
      retry = old;
  }
  (vault.recoveryGenesis ??= {})[digest] = genesis;
  if (retry) return retry;
  vault.recoveries.push(item);
  return item;
}

export function persist(vault, password, save, unlock) {
  save(vault, password);
  const copy = unlock(password);
  for (const key of [
    "recoveries",
    "recoveryGenesis",
    "pendingRemoval",
    "pendingNetworks",
  ]) {
    if (JSON.stringify(vault[key]) !== JSON.stringify(copy[key]))
      throw Error(
        "Encrypted validator backup verification failed. Removal cancelled.",
      );
  }
}

function available(vault, item) {
  return (
    !!item.ready &&
    !obsoleteSigner(vault, item) &&
    !item.assigned &&
    !vault.recoveries.some((x) => same(x, item) && newer(x, item)) &&
    !vault.snapshots?.some((c) =>
      c.signers.some(
        (x) =>
          same(x, item) &&
          (newer(x, item) ||
            x.digest !== item.digest ||
            (c.node && c.full.restored && c.full.restored >= item.created)),
      ),
    ) &&
    vault.recoveries.findLast((x) => same(x, item)) === item
  );
}
export function recoveryList(vault) {
  return (vault.recoveries ?? []).map((item) => {
    const {
      id,
      network,
      chain,
      name,
      height,
      round,
      step,
      address,
      created,
      digest,
    } = item;
    return {
      id,
      network,
      chain,
      name,
      height,
      round,
      step,
      address,
      created,
      digest,
      assigned: item.assigned?.name,
      role: item.role,
      available: available(vault, item),
    };
  });
}

function confirmed(vault, input) {
  const item = vault.recoveries?.find((x) => x.id === input.id);
  if (
    !item ||
    !available(vault, item) ||
    input.approved !== true ||
    input.confirmation !== item.address
  )
    throw Error(
      "Select the latest completed backup, confirm the address and retire all other copies first.",
    );
  const genesis = vault.recoveryGenesis[item.digest];
  const state = validateSigning(item.files, item.peer, item.chain);
  if (
    sha(genesis) !== item.digest ||
    JSON.parse(genesis).chain_id !== item.chain ||
    Object.entries(state).some(([k, v]) => item[k] !== v)
  )
    throw Error("Inconsistent recovery files.");
  return item;
}

export function prepareRecovery({
  folder,
  vault,
  input,
  network,
  chain,
  data,
  existing,
}) {
  const item = confirmed(vault, input);
  if (
    network === "main" ||
    item.network !== network ||
    item.chain !== chain ||
    item.digest !== data.digest ||
    input.role !== "validator" ||
    (item.role && item.role !== "validator")
  )
    throw Error(
      "Choose a validator backup for this exact network and genesis.",
    );
  if (existsSync(join(folder, "recovery", item.id)))
    throw Error(
      "A private copy already exists in the recovery folder. Retire that copy before using Add node.",
    );
  if (
    [...existing, ...data.validators, ...data.nodes].some(
      (n) =>
        n.id === item.peer ||
        n.recovery?.address === item.address ||
        n.validatorAddress === item.address,
    )
  )
    throw Error(
      "This validator or its original peer is already on this network.",
    );
  return item;
}

function reserve(folder, item) {
  const root = join(folder, "recovery");
  mkdirSync(root, { mode: 0o700, recursive: true });
  const s = lstatSync(root);
  if (
    !s.isDirectory() ||
    s.uid !== process.getuid() ||
    s.mode & 0o077 ||
    !/^[a-f0-9-]{36}$/.test(item.id)
  )
    throw Error("Check the recovery directory and permissions.");
  const path = join(root, item.id);
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch {
    throw Error(
      "Cannot create a fresh recovery folder. Check for an existing copy at " +
        path,
    );
  }
  return path;
}

export function claimRecovery(
  folder,
  vault,
  item,
  node,
  password,
  save,
  unlock,
) {
  const path = reserve(folder, item);
  item.assigned = { peer: node.id, name: node.name };
  try {
    persist(vault, password, save, unlock);
  } finally {
    rmSync(path, { recursive: true });
  }
}

export function restoreValidator(folder, vault, input) {
  const item = confirmed(vault, input);
  const genesis = vault.recoveryGenesis[item.digest];
  const path = reserve(folder, item);
  try {
    for (const d of ["config", "data"])
      mkdirSync(join(path, d), { mode: 0o700 });
    [...signingPaths, "config/genesis.json"].forEach((name, i) =>
      writeFileSync(join(path, name), i === 3 ? genesis : item.files[i], {
        flag: "wx",
        mode: 0o600,
        flush: true,
      }),
    );
    return { path };
  } catch (e) {
    rmSync(path, { recursive: true, force: true });
    throw e;
  }
}
