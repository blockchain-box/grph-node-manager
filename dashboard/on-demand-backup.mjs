import fs from "node:fs";
import { join } from "node:path";
import {
  createArchive,
  verifyNetwork,
  currentCopy,
} from "./network-recovery.mjs";
import { homeChunks, stoppedHomes } from "./removal-guard.mjs";
import { ownedFile, snapshot } from "./signing-files.mjs";
import { archiveSigner } from "./validator-recovery.mjs";

function commit(
  { folder, network, vault, save, unlock, password },
  archive,
  genesis,
  sources,
  node,
  credentials,
  kind,
) {
  const stage = {};
  const signers = sources
    .filter((x) => x.files)
    .map(({ n, files }) =>
      archiveSigner(
        stage,
        { network, digest: archive.copy.digest, genesis },
        n,
        files,
      ),
    );
  archive.finish(signers, genesis);
  const full = archive.copy;
  const entry = {
    network,
    full,
    node,
    kind,
    signers,
    credentials: structuredClone(credentials),
  };
  if (!currentCopy(vault, entry))
    throw Error(
      "Vault contains newer or conflicting signing state. Check the original node.",
    );
  verifyNetwork(folder, full, { recoveries: signers }, undefined, !!node);
  (vault.snapshots ??= []).push(entry);
  save(vault, password);
  const checked = unlock(password).snapshots?.at(-1);
  if (
    checked?.full.id !== full.id ||
    JSON.stringify(checked) !== JSON.stringify(entry)
  )
    throw Error("Vault backup verification failed.");
  verifyNetwork(
    folder,
    checked.full,
    { recoveries: checked.signers },
    undefined,
    !!node,
  );
  return { id: full.id, created: full.created, external: !!full.external };
}

async function capture(ctx, data, chosen, founder) {
  const { dir, folder, network, cloud, unlock, password } = ctx;
  const vault = unlock(password);
  const credentials = vault[network];
  const record = JSON.parse(ownedFile(dir, "network.json"));
  if (record.digest !== data.digest || credentials?.digest !== data.digest)
    throw Error("Network changed before backup.");
  const genesis = ownedFile(dir, "export/genesis.json", 128 * 1024 * 1024);
  const members = (chosen ? (founder ? [] : [chosen]) : data.nodes).map((n) =>
    JSON.parse(ownedFile(dir, "followers/" + n.name + "/node.json")),
  );
  if (chosen)
    record.validators = record.validators.filter(
      (v) => founder && v.id === chosen.id,
    );
  const selectedIds = [...record.validators, ...members]
    .map((n) => n.id)
    .sort();
  const expectedIds = (chosen ? [chosen] : [...data.validators, ...data.nodes])
    .map((n) => n.id)
    .sort();
  if (JSON.stringify(selectedIds) !== JSON.stringify(expectedIds))
    throw Error("Network membership changed before backup.");
  const archive = createArchive(folder, network, record, members, {});
  const local = [],
    remote = [],
    sources = [];
  if (data.remote && record.validators.length)
    remote.push({
      host: data.remote,
      group: record.validators,
      ids: data.validators.map((x) => x.id),
      onlyPeer: chosen?.id,
    });
  else
    for (const n of record.validators)
      local.push({ n, home: join(dir, "validator-" + n.name) });
  for (const n of members) {
    if (n.remote)
      remote.push({ host: n.remote, member: n.name, group: [n], ids: [n.id] });
    else local.push({ n, home: join(dir, "followers", n.name, "home") });
  }
  return stoppedHomes(
    dir,
    local.map((x) => x.home),
    async () => {
      for (const { n, home } of local) {
        sources.push({ n, files: snapshot(home, data.digest, !!n.socket) });
        for (const part of homeChunks(home, n.id)) archive.add(part);
      }
      for (const { host, member, group, ids, onlyPeer } of remote) {
        const { signing } = await cloud.removal(
          host,
          vault,
          {
            ids,
            member,
            onlyPeer,
            digest: data.digest,
            whole: true,
            backup: true,
          },
          archive.add,
        );
        if (!Array.isArray(signing) || signing.length !== group.length)
          throw Error("Missing VM backup data.");
        group.forEach((n, i) => sources.push({ n, files: signing[i] }));
      }
      if (chosen && sources[0]?.n.id !== chosen.id)
        throw Error("Selected node changed.");
      return commit(
        { ...ctx, vault },
        archive,
        genesis,
        sources,
        chosen?.name,
        chosen
          ? {
              ca: credentials.ca,
              peer: founder
                ? credentials.peers?.find((x) => x.name === chosen.name)
                : credentials.followers?.[chosen.id],
            }
          : credentials,
        chosen ? (founder ? "founder" : "member") : "network",
      );
    },
  );
}

export async function backupProfile(ctx, input) {
  const { view, network, unlock, act, password } = ctx;
  const data = await view();
  const all = [...data.validators, ...(data.nodes ?? [])];
  const whole = input.action === "backupNetwork";
  const chosen = whole
    ? undefined
    : all.find((n) => n.id === input.id && n.name === input.name);
  const founder = chosen && data.validators.includes(chosen);
  const group = whole || founder;
  if (
    !data.digest ||
    input.digest !== data.digest ||
    input.approved !== true ||
    (!whole && !chosen) ||
    JSON.stringify(input.ids) !== JSON.stringify(all.map((n) => n.id).sort())
  )
    throw Error("Refresh Nodes and confirm the selected backup.");
  const keys = unlock(password)[network];
  if (keys?.digest !== data.digest)
    throw Error("Vault and network must match.");
  const running = group
    ? data.running || data.nodes.some((n) => n.running)
    : chosen.running;
  const members = data.nodes.filter(
    (n) => n.running && (group || n.id === chosen.id),
  );
  const founders = group && data.running;
  if (running) {
    if (input.pause !== true)
      throw Error("Approve a temporary stop before backing up a running node.");
    if (
      (group && data.canStop === false) ||
      members.some((n) => !n.owned && !n.controllable)
    )
      throw Error(
        "Cannot verify the running controller. Stop the selected nodes first.",
      );
    if (
      founders &&
      (network === "main" ||
        !keys.ca ||
        !(Date.parse(data.expires) > Date.now()))
    )
      throw Error(
        "Stop this network manually before backup. Check external signers and certificates before relaunch.",
      );
    if (!data.running && !(ctx.participantJoins && data.bootstrap))
      throw Error(
        "Stop the disconnected node first. A running founder is required to reconnect.",
      );
  }
  const run = (action, name, extra = {}) =>
    act({
      action,
      name,
      digest: data.digest,
      password,
      approved: true,
      ...extra,
    });
  let saved,
    error,
    paused = false;
  try {
    if (running) {
      await run(group ? "stop" : "stopNode", chosen?.name);
      paused = true;
    }
    saved = await capture(ctx, data, chosen, founder);
  } catch (e) {
    error = e;
  }
  if (paused) {
    const failures = [];
    if (founders) {
      try {
        await run("launch", undefined, {
          resumeMembers: members
            .filter((n) => n.role === "validator")
            .map((n) => n.id),
        });
      } catch {
        failures.push("founders");
      }
    }
    for (const n of members) {
      if (founders && n.role === "validator") continue;
      try {
        await run("startNode", n.name);
      } catch {
        failures.push(n.name);
      }
    }
    if (failures.length)
      throw Error(
        (saved
          ? "Backup verified. "
          : "Backup failed. " + error.message + " ") +
          "Could not restart " +
          failures.join(", ") +
          ". Check Nodes before restarting.",
      );
  }
  if (error && running && !paused)
    throw Error(
      error.message +
        " Check Nodes for any services that stopped before the interruption.",
    );
  if (error) throw error;
  return { ...saved, resumed: paused };
}

export async function backupInstallation(ctx, input) {
  const { root, folder, network, manage, unlock, password, inventory } = ctx;
  const { name, digest } = input;
  const node = (await inventory(network)).nodes.find((x) => x.name === name);
  if (!node?.consistent || node.genesis !== digest || input.approved !== true)
    throw Error("Review the selected installation.");
  const vault = unlock(password);
  const dir = join(root, network, name),
    home = join(dir, "home");
  const plan = JSON.parse(
    (
      await manage({
        action: "cleanup-preview",
        scope: "node",
        network,
        name,
        targets: [{ type: "home" }],
      })
    ).stdout,
  );
  const entry = plan.hosts[0]?.nodes[0];
  if (entry?.dir !== dir || entry.name !== name || entry.network !== network)
    throw Error("Installation changed.");
  if (entry.loaded && input.pause !== true)
    throw Error("Approve a brief service interruption.");
  if (entry.loaded && node.externalSigner)
    throw Error("Stop this external signer installation manually first.");
  const service = (action) => manage({ action, network, name });
  if (entry.loaded) await service("stop");
  let saved;
  try {
    const identity = JSON.parse((await service("identity")).stdout);
    const n = {
      id: identity.nodeId,
      name,
      role: entry.role,
      socket: node.externalSigner,
    };
    const archive = createArchive(
      folder,
      network,
      { digest, version: node.version, validators: [n] },
      [],
      {},
    );
    saved = await stoppedHomes(
      dir,
      [home],
      async () => {
        const genesis = ownedFile(
          home,
          "config/genesis.json",
          128 * 1024 * 1024,
        );
        const files = snapshot(home, digest, node.externalSigner);
        for (const part of homeChunks(home, n.id)) archive.add(part);
        return commit(
          { ...ctx, vault },
          archive,
          genesis,
          [{ n, files }],
          name,
          { peer: vault.peers.find((p) => p.name === name) },
          "installation",
        );
      },
      "operator",
    );
    return { ...saved, resumed: entry.loaded };
  } finally {
    if (entry.loaded)
      try {
        await service("start");
      } catch {
        throw Error(
          (saved ? "Backup verified. " : "Backup failed. ") +
            "Restart the installation from Nodes.",
        );
      }
  }
}

function occupied(folder, e) {
  const base = join(
    folder,
    e.network === "dev" ? "devnet" : "profiles/" + e.network,
  );
  return fs.existsSync(
    e.kind === "installation"
      ? join(folder, "..", ".grph-nodes", e.network, e.node)
      : e.kind === "member"
        ? join(base, "followers", e.node)
        : base,
  );
}
export function nodeCopies(folder, vault) {
  return (vault.snapshots ?? [])
    .filter((e) => e.node)
    .map((e) => ({
      id: e.full.id,
      created: e.full.created,
      name: e.node,
      network: e.network,
      digest: e.full.digest,
      external: !!e.full.external,
      available: !occupied(folder, e) && currentCopy(vault, e),
    }));
}
export function restoreNodeCopy(folder, vault, input, save) {
  const e = vault.snapshots?.find((x) => x.node && x.full.id === input.id);
  if (
    !e ||
    !currentCopy(vault, e) ||
    occupied(folder, e) ||
    input.approved !== true ||
    input.confirmation !== e.node ||
    !/^[a-f0-9-]{36}$/.test(e.full.id)
  )
    throw Error(
      "Verify the latest backup and retire the original node before recovery.",
    );
  const parent = join(folder, "recovery");
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(parent);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error("Check recovery directory permissions.");
  const path = join(parent, e.full.id);
  fs.mkdirSync(path, { mode: 0o700 });
  try {
    verifyNetwork(folder, e.full, { recoveries: e.signers }, path, true);
    e.full.restored = new Date().toISOString();
    for (const signer of e.signers)
      signer.assigned = {
        peer: signer.peer,
        name: e.node,
        at: e.full.restored,
      };
    save(vault, input.password);
    return { path };
  } catch (err) {
    fs.rmSync(path, { recursive: true, force: true });
    throw err;
  }
}
