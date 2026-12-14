import { networkBackup, verifyNetwork } from "./network-recovery.mjs";
import { archiveSigner, persist } from "./validator-recovery.mjs";
import { ownedFile, snapshot } from "./signing-files.mjs";
import { join } from "node:path";
import { renameSync, existsSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homeChunks, stoppedHomes } from "./removal-guard.mjs";
const { inspectLocal, removeLocal } = await import(
  new URL("local-reset.js", import.meta.resolve("@grph-net/node-manager"))
);

// Older clients omit the choice. Never silently downgrade their backups.
export function removalBackup(input, scope, whole = false) {
  const mode =
    input.backupMode === undefined
      ? whole
        ? "full"
        : "keys"
      : input.backupMode;
  if (mode !== "keys" && mode !== "none" && !(whole && mode === "full"))
    throw Error("Choose a valid backup option.");
  const phrase = "DELETE " + scope + (mode === "none" ? " WITHOUT BACKUP" : "");
  if (input.approved !== true || input.confirmation !== phrase)
    throw Error(
      "Confirm the exact removal and acknowledge permanent data loss.",
    );
  return mode;
}

export async function removeProfile(
  { folder, dir, network, view, unlock, save, cloud },
  input,
) {
  const whole = input.action === "removeNetwork";
  const data = await view();
  const v = whole ? undefined : data.nodes?.find((n) => n.name === input.name);
  const scope = whole ? network : network + "/" + v?.name;
  if (
    !data.digest ||
    input.digest !== data.digest ||
    (!whole && (!v || input.id !== v.id))
  )
    throw Error("The selected network or node changed. Refresh Nodes.");
  const mode = removalBackup(input, scope, whole);
  const backup = mode !== "none";
  const vault = unlock(input.password),
    keys = vault[network];
  if (!keys || keys.digest !== data.digest)
    throw Error("The vault does not match this network.");
  const nodes = whole ? data.nodes : [v];
  if ((whole && data.running) || nodes.some((n) => n.running))
    throw Error("Stop the selected nodes before removing them.");
  if (
    whole &&
    JSON.stringify(input.ids) !==
      JSON.stringify([...data.validators, ...nodes].map((n) => n.id).sort())
  )
    throw Error("The node list changed. Review the network again.");
  const root = join(dir, "followers");
  if (whole && existsSync(root) && readdirSync(root).length !== nodes.length)
    throw Error("Unrecognized node files. Inspect the profile before removal.");
  const path = whole ? dir : join(root, v.name);
  const homes = nodes
    .filter((n) => !n.remote)
    .map((n) => join(root, n.name, "home"));
  if (whole && !data.remote)
    homes.push(...data.validators.map((x) => join(dir, "validator-" + x.name)));
  const targets = nodes
    .filter((n) => n.remote)
    .map((n) => ({ remote: n.remote, member: n.name, ids: [n.id] }));
  if (whole && data.remote)
    targets.push({
      remote: data.remote,
      ids: data.validators.map((x) => x.id),
    });
  const initial = await inspectLocal(path, true);
  if (!initial.directory) throw Error("Expected an owned node directory.");
  await stoppedHomes(dir, homes, async () => {
    const plan = await inspectLocal(path, true);
    const backups = [];
    const full =
      mode === "full" ? networkBackup(folder, dir, data, network, vault) : null;
    const context = {
      network,
      digest: data.digest,
      genesis: backup
        ? ownedFile(dir, "export/genesis.json", 128 * 1024 * 1024)
        : undefined,
    };
    const capture = (node, files) => {
      if (files === null && network === "main") {
        if (
          (!nodes.includes(node) || node.role === "validator") &&
          input.externalBackup !== true
        )
          throw Error("Verify the external signer backup first.");
        return;
      }
      backups.push(archiveSigner(vault, context, node, files));
    };
    const local = nodes.filter((n) => !n.remote);
    if (whole && !data.remote) local.push(...data.validators);
    if (backup)
      local.forEach((node, i) =>
        capture(node, snapshot(homes[i], data.digest, !!node.socket)),
      );
    if (full)
      local.forEach((n, i) => {
        for (const part of homeChunks(homes[i], n.id)) full.add(part);
      });
    const jobs = [];
    const keysForRetry = [];
    for (const { remote, member, ids } of targets) {
      const request = {
        member,
        ids,
        whole: !!full,
        backup,
        digest: data.digest,
      };
      const key = JSON.stringify([
        network,
        data.digest,
        remote.workspace,
        remote.user,
        remote.host,
        remote.port,
        ids,
      ]);
      keysForRetry.push(key);
      const { fingerprint, absent, signing } = await cloud.removal(
        remote,
        vault,
        request,
        full?.add,
      );
      const group = member
        ? nodes.filter((n) => n.name === member)
        : data.validators;
      if (absent && vault.pendingRemoval?.includes(key)) {
        if (!backup) continue;
        for (const node of group) {
          full?.resume(node.id);
          const old = vault.recoveries?.findLast(
            (x) => x.peer === node.id && x.digest === data.digest && !x.ready,
          );
          if (old) capture(node, old.files);
          else if (network === "main") capture(node, null);
          else throw Error("Missing verified VM backup.");
        }
        continue;
      }
      if (!/^[a-f0-9]{64}$/.test(fingerprint))
        throw Error("Could not verify the VM workspace.");
      if (backup) {
        if (!Array.isArray(signing) || signing.length !== group.length)
          throw Error("Missing VM signing files.");
        group.forEach((node, i) => capture(node, signing[i]));
      }
      jobs.push(async () => {
        const result = await cloud.removal(remote, vault, {
          ...request,
          fingerprint,
        });
        if (!result.removed) throw Error("Could not confirm VM cleanup.");
      });
    }
    const current = await inspectLocal(path, true);
    if (current.fingerprint !== plan.fingerprint)
      throw Error("Node files changed during review. Retry removal.");
    // A dropped SSH session can lose the final reply after a directory was
    // deleted. Only accept a missing workspace previously verified in this vault.
    if (jobs.length) {
      vault.pendingRemoval = [
        ...new Set([...(vault.pendingRemoval ?? []), ...keysForRetry]),
      ];
    }
    full?.finish(backups, context.genesis);
    if (backup) persist(vault, input.password, save, unlock);
    else if (jobs.length) save(vault, input.password);
    if (full) {
      const checked = unlock(input.password);
      verifyNetwork(folder, checked.pendingNetworks[network], checked);
      delete vault.pendingNetworks[network];
      if ((await inspectLocal(path, true)).fingerprint !== plan.fingerprint)
        throw Error("Files changed during archival.");
    }
    if (jobs.length) {
      for (const job of jobs) await job();
      if ((await inspectLocal(path, true)).fingerprint !== plan.fingerprint)
        throw Error(
          "Local files changed during VM cleanup. Review removal again.",
        );
    }
    for (const backup of backups) backup.ready = true;
    if (vault.pendingRemoval)
      vault.pendingRemoval = vault.pendingRemoval.filter(
        (k) => !keysForRetry.includes(k),
      );
    const archived = whole
      ? keys
      : { followers: { [v.id]: keys.followers?.[v.id] } };
    if (whole) delete vault[network];
    else if (keys.followers) delete keys.followers[v.id];
    vault.archives ??= [];
    vault.archives.push({
      network,
      name: v?.name,
      digest: data.digest,
      removed: new Date().toISOString(),
      credentials: archived,
      full: full?.copy,
      names: Object.fromEntries(nodes.map((n) => [n.id, n.name])),
      connections: targets
        .filter((t) => t.remote.connection)
        .map((t) => ({
          id: t.remote.connection,
          label: network + " / " + (t.member ?? "founders"),
        })),
    });
    // Keep a reversible local rename until the encrypted archive is committed.
    const staged = path + ".removing-" + randomUUID();
    renameSync(path, staged);
    try {
      save(vault, input.password);
    } catch (e) {
      renameSync(staged, path);
      throw e;
    }
    await removeLocal(await inspectLocal(staged, true));
  });
  return { removed: scope };
}
