import {
  verifyServices,
  servicesFor,
  portsForServices,
} from "./node-services.mjs";
import { join } from "node:path";
import {
  existsSync,
  renameSync,
  mkdirSync,
  readFileSync,
  rmSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { X509Certificate } from "node:crypto";

const valid = /^[a-z][a-z0-9-]{0,30}$/;
const roles = ["rpc", "archive", "sentry", "validator"];
const portsFor = (base, index) =>
  Object.fromEntries(Object.entries(base).map(([k, p]) => [k, p + index * 10]));
const queries = async (v, path) => {
  const response = await fetch("http://127.0.0.1:" + v.ports.rpc + "/" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw Error("RPC unavailable");
  return (await response.json()).result;
};

// Require two advancing, independently matched blocks after the saved height.
// A signed commit by the retiring address means the backup cannot be trusted.
export async function recoveryCheckpoint({
  current,
  live,
  chain,
  item,
  previous,
  query = queries,
}) {
  if (
    current.syncing !== false ||
    !current.peers ||
    !Number.isSafeInteger(current.height) ||
    !current.validatorAddress ||
    current.validatorAddress === item.address ||
    Number(current.votingPower) !== 0
  )
    return;
  const founder = await query(live, "status");
  const tip = Number(founder.sync_info.latest_block_height);
  if (
    founder.node_info.id !== live.id ||
    founder.node_info.network !== chain ||
    founder.sync_info.catching_up !== false ||
    !Number.isSafeInteger(tip) ||
    Math.abs(current.height - tip) > 1
  )
    return;
  const height = Math.min(tip, current.height);
  if (BigInt(height) <= BigInt(item.height) + 1n || height <= 1) return;
  const [a, b] = await Promise.all([
    query(current, "block?height=" + height),
    query(live, "block?height=" + height),
  ]);
  if (
    !a.block_id.hash ||
    a.block_id.hash !== b.block_id.hash ||
    a.block.header.chain_id !== chain ||
    a.block.header.height !== String(height)
  )
    throw Error("Founder block mismatch. Validator activation refused.");
  const commit = a.block.last_commit;
  if (commit.height !== String(height - 1) || !commit.signatures?.length)
    throw Error("Cannot verify the latest commit.");
  if (
    commit.signatures.some(
      (s) => s.validator_address?.toUpperCase() === item.address && s.signature,
    )
  )
    throw Error(
      "This validator signed after the backup. Keep it stopped and recover its latest state.",
    );
  if (
    previous &&
    (height < previous.height ||
      previous.temporary !== current.validatorAddress)
  )
    throw Error("Replacement changed while syncing.");
  return {
    height,
    temporary: current.validatorAddress,
    ready: !!previous && height > previous.height,
  };
}

export function profileNodes({
  checkSolana,
  recovery,
  resources,
  dir,
  folder,
  chain,
  network,
  base,
  genesis,
  command,
  env,
  environment,
  hash,
  write,
  issue,
  save,
  unlock,
  startProcess,
  stopProcess,
  available,
  cloud,
  participantJoins,
}) {
  const root = join(dir, "followers");
  const workers = new Map();
  const home = (name) => join(root, name, "home");
  function entries(data) {
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && valid.test(e.name))
      .flatMap((e) => {
        const file = join(root, e.name, "node.json");
        if (!existsSync(file)) return [];
        const v = JSON.parse(readFileSync(file, "utf8"));
        if (
          v.name !== e.name ||
          v.digest !== data.digest ||
          !roles.includes(v.role) ||
          !Number.isInteger(v.index) ||
          v.index < 1 ||
          v.index > 9 ||
          !/^[a-f0-9]{40}$/i.test(v.id)
        )
          throw Error("Check the saved node profile for " + e.name + ".");
        return [{ ...v, ports: portsFor(base, v.index) }];
      });
  }
  async function inspect(v, data) {
    const current = {
      ...v,
      owned: workers.has(v.name),
      running: workers.has(v.name),
    };
    try {
      const status = await queries(v, "status");
      if (status.node_info.id !== v.id || status.node_info.network !== chain)
        return current;
      current.running = true;
      current.indexing = status.node_info.other?.tx_index;
      current.latestBlockTime = status.sync_info.latest_block_time;
      current.votingPower = status.validator_info?.voting_power;
      current.validatorAddress = status.validator_info?.address;
      current.height = Number(status.sync_info.latest_block_height);
      current.syncing = status.sync_info.catching_up;
      const peers = (await queries(v, "net_info")).peers ?? [];
      current.peerCount = peers.length;
      current.peers = peers.filter(
        (p) =>
          data.validators.some((x) => x.id === p.node_info.id) ||
          (participantJoins && data.bootstrap?.some(
            (peer) => peer.split("@")[0].toLowerCase() === p.node_info.id,
          )),
      ).length;
    } catch {}
    return current;
  }
  const list = (data, monitor) =>
    Promise.all(
      entries(data).map(async (v) => {
        const current = await inspect(v, data);
        if (monitor)
          current.resources = await resources?.(
            home(v.name),
            v.remote,
            workers.get(v.name),
            current.running,
          );
        return current;
      }),
    );
  async function stop(name) {
    const worker = workers.get(name);
    if (worker) await stopProcess(worker);
  }
  const close = () => Promise.all([...workers.keys()].map(stop));
  function settings(v, data) {
    const options = environment(v, data);
    delete options.GRPH_SIGNER_SOCKET;
    return {
      ...options,
      ROLE: v.role,
      GRPH_ROLE: v.role,
      GRPH_NODE_HOME: home(v.name),
    };
  }
  async function free(ports, services) {
    for (const port of portsForServices(ports, services)) await available(port);
  }
  async function create(data, name, role, existing, host, vault, services) {
    if (!roles.includes(role) || (network === "main" && role === "validator"))
      throw Error(
        "Choose a supported node role. Mainnet validators require external signers.",
      );
    if (
      data.validators.some((v) => v.name === name) ||
      existsSync(join(folder, "..", ".grph-nodes", network, name)) ||
      existsSync(join(root, name))
    )
      throw Error("This name already has a home. Choose another name.");
    let v;
    for (let index = 1; index <= 9; index++) {
      if (existing.some((item) => item.index === index)) continue;
      const ports = portsFor(base, index);
      try {
        await free(ports, services);
      } catch {
        continue;
      }
      v = { name, role, index, ports, services, digest: data.digest };
      break;
    }
    if (!v)
      throw Error(
        "No free local node port group. Check for port conflicts or use another host.",
      );
    return install(v, data, host, vault);
  }
  async function install(v, data, host, vault) {
    const name = v.name;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!lstatSync(root).isDirectory())
      throw Error("Expected a private node directory.");
    const target = join(root, name);
    mkdirSync(target, { mode: 0o700 });
    try {
      if (host) {
        const { id, remote } = await cloud.install(host, vault, {
          action: "join",
          member: v,
          genesis: readFileSync(genesis, "utf8"),
          data: {
            network,
            digest: data.digest,
            version: data.version,
            ...(participantJoins && {
              participant: data.participant,
              bootstrap: data.bootstrap,
              source: data.source,
            }),
            validators: data.validators.map(({ id, name, ports }) => ({
              id,
              name,
              ports,
            })),
          },
        });
        if (!/^[a-f0-9]{40}$/i.test(id))
          throw Error("Invalid remote peer identity.");
        v.id = id;
        v.remote = remote;
      } else {
        await command(
          "joining the selected genesis",
          join(dir, "grph/scripts/operate.sh"),
          ["join"],
          settings(v, data),
        );
        if (hash(join(home(name), "config/genesis.json")) !== data.digest)
          throw Error("Installed genesis differs from the selected profile.");
        const daemon = (...args) =>
          command("node identity", env.GRPHD, [...args, "--home", home(name)]);
        for (const [key, value] of [
          ["moniker", name],
          ["p2p.allow_duplicate_ip", "true"],
          ["p2p.addr_book_strict", "false"],
        ])
          await daemon(
            "config",
            "set",
            "config",
            key,
            value,
            "--skip-validate",
          );
        v.id = await daemon("comet", "show-node-id");
        if (!/^[a-f0-9]{40}$/i.test(v.id))
          throw Error("Invalid peer identity.");
      }
      write(join(target, "node.json"), JSON.stringify(v));
      return v;
    } catch (e) {
      rmSync(target, { recursive: true, force: true });
      throw e;
    }
  }
  async function act(
    data,
    {
      action,
      name,
      role,
      password,
      digest,
      target,
      services,
      provision,
      replaceCredential,
      stopExisting,
      bootstrap,
      recoveryId,
      approved,
      confirmation,
    },
  ) {
    if (typeof name !== "string" || !valid.test(name))
      throw Error(
        "Start with a lowercase letter. Use up to 31 lowercase letters, digits or hyphens.",
      );
    if (digest !== data.digest)
      throw Error("The selected genesis changed. Refresh the profile.");
    const existing = entries(data);
    let v = existing.find((v) => v.name === name);
    const end = workers.has(name) ? () => stop(name) : stopExisting;
    if (["stopNode", "restartNode"].includes(action) && !end)
      throw Error(
        "Could not verify the running node. Refresh Nodes and try again.",
      );
    if (action === "stopNode") return end();
    if (action === "addNode" && v)
      throw Error("This node already exists. Select it in Nodes to start it.");
    if (action !== "addNode" && !v)
      throw Error("No such node on this network.");
    const vault = unlock(password),
      keys = vault[network];
    if (
      keys?.digest !== data.digest ||
      !keys.ca ||
      hash(genesis) !== data.digest ||
      JSON.parse(readFileSync(genesis, "utf8")).chain_id !== chain
    )
      throw Error("Profile, vault and genesis must match.");
    if (
      recoveryId !== undefined &&
      (action !== "addNode" || typeof recoveryId !== "string" || !recoveryId)
    )
      throw Error("Choose a backup when adding a validator.");
    if (v?.recovery?.pending)
      throw Error(
        "This restore did not finish. Check the stopped node and its Vault backup before retrying.",
      );
    const item = recoveryId
      ? recovery.prepareRecovery({
          folder,
          vault,
          input: { id: recoveryId, role, approved, confirmation },
          network,
          chain,
          data,
          existing,
        })
      : undefined;
    const assignment = v?.recovery
      ? vault.recoveries?.findLast(
          (r) => r.address === v.recovery.address && r.chain === chain,
        )
      : undefined;
    if (
      v?.recovery &&
      (!assignment ||
        assignment.id !== v.recovery.id ||
        assignment.assigned?.peer !== v.id ||
        assignment.digest !== digest)
    )
      throw Error("Vault no longer matches the restored validator.");
    const live = bootstrap
      ? data.validators[0]
      : data.validators.find((x) => x.height > 0);
    if (!live && !(participantJoins && data.bootstrap))
      throw Error(
        participantJoins
          ? "Start a founding validator before connecting a node."
          : "Start this network in Network setup before connecting a node.",
      );
    const selected = servicesFor(
      v?.role ?? role,
      services === undefined ? v?.services : services,
    );
    await checkSolana?.(selected);
    const participant = participantJoins && data.participant;
    let credential;
    if (participant) {
      keys.followers ??= {};
      const current = v && keys.followers[v.id];
      const expired =
        !current ||
        Date.parse(new X509Certificate(current.cert).validTo) <= Date.now();
      if (
        !v ||
        replaceCredential ||
        (expired && data.enrollment && !data.enrollment.requiresCode)
      )
        credential = await provision();
      const fingerprint = (pem) => new X509Certificate(pem).fingerprint256;
      if (
        credential &&
        fingerprint(credential.ca.cert) !== fingerprint(keys.ca.cert)
      )
        throw Error(
          "The certificate authority differs from the joined network.",
        );
      const peer = credential?.peer ?? current;
      if (
        !peer ||
        Date.parse(new X509Certificate(peer.cert).validTo) <= Date.now()
      )
        throw Error(
          "Use Advanced settings to renew this node’s peer certificate.",
        );
      if (
        Object.entries(keys.followers).some(
          ([id, entry]) =>
            id !== v?.id && fingerprint(entry.cert) === fingerprint(peer.cert),
        )
      )
        throw Error("Use a separate peer certificate for each node.");
    }
    if (!v)
      v = await create(data, name, role, existing, target, vault, selected);
    v.services = selected;
    const saveNode = () => {
      const file = join(root, name, "node.json");
      write(file + ".tmp", JSON.stringify(v));
      renameSync(file + ".tmp", file);
    };
    if (item) {
      v.recovery = { id: item.id, address: item.address, pending: true };
      saveNode();
    }
    if (
      !v.remote &&
      hash(join(home(name), "config/genesis.json")) !== data.digest
    )
      throw Error("Node genesis mismatch. Start cancelled.");
    keys.followers ??= {};
    let cert = keys.followers[v.id];
    if (participant && credential) {
      cert = keys.followers[v.id] = credential.peer;
      save(vault, password);
    } else if (
      !participant &&
      (!cert ||
        Date.parse(new X509Certificate(cert.cert).validTo) <= Date.now())
    ) {
      cert = issue(folder, keys.ca, name, network + "-node").peer;
      keys.followers[v.id] = cert;
      save(vault, password);
    }
    if (action === "restartNode") await end();
    if (assignment) {
      const { height, round, step, address } = assignment;
      const check = {
        member: name,
        ids: [v.id],
        digest,
        chain,
        verifyOnly: { height, round, step, address },
      };
      const result = v.remote
        ? await cloud.installSigner(v.remote, vault, check)
        : await recovery.installSigner(dir, home(name), check);
      if (!result.verified)
        throw Error("Unable to verify the restored signing state.");
    }
    await free(v.ports, selected);
    const child = v.remote
      ? await cloud.run(v.remote, vault, v, data, keys.ca, cert, true)
      : startProcess(home(name), settings(v, data), keys.ca, cert, selected);
    workers.set(name, child);
    child.once("close", () => workers.delete(name));
    try {
      let checkpoint;
      for (let i = 0; i < (item ? 300 : 60) && workers.has(name); i++) {
        await delay(1000);
        const current = await inspect(v, data);
        if (!current.peers || !current.height) {
          checkpoint = undefined;
          continue;
        }
        if (assignment && current.syncing !== false) continue;
        if (item) {
          checkpoint = await recoveryCheckpoint({
            current,
            live,
            chain,
            item,
            previous: checkpoint,
          });
          if (!checkpoint?.ready) continue;
        }
        if (
          !item &&
          v.recovery &&
          current.validatorAddress !== v.recovery.address
        )
          throw Error("Unexpected validator identity after recovery.");
        const height = Math.min(
          !live || bootstrap
            ? current.height
            : item
              ? checkpoint.height
              : live.height,
          current.height,
        );
        try {
          const query = "block?height=" + height;
          const [block, founder] = await Promise.all([
            queries(v, query),
            live && queries(live, query),
          ]);
          if (!block.block_id.hash) continue;
          if (founder) {
            if (block.block_id.hash !== founder.block_id.hash) continue;
          } else if (
            block.block.header.chain_id !== chain ||
            Number(block.block.header.height) !== height
          )
            continue;
        } catch {
          continue;
        }
        await verifyServices(current, () =>
          resources(home(name), v.remote, child, true),
        );
        if (!workers.has(name))
          throw Error("Node stopped while verifying services.");
        if (item) {
          await stop(name);
          recovery.claimRecovery(
            folder,
            vault,
            item,
            v,
            password,
            save,
            unlock,
          );
          const request = {
            member: name,
            ids: [v.id],
            digest,
            chain,
            address: item.address,
            temporary: checkpoint.temporary,
            files: item.files.slice(0, 2),
          };
          const result = v.remote
            ? await cloud.installSigner(v.remote, vault, request)
            : await recovery.installSigner(dir, home(name), request);
          if (!result.installed)
            throw Error(
              "Cannot confirm signer installation. Leave this node stopped.",
            );
          v.recovery.pending = false;
          saveNode();
          return await act(data, {
            action: "startNode",
            name,
            password,
            digest,
          });
        }
        saveNode();
        return;
      }
      if (item)
        throw Error(
          "The replacement did not catch up and verify advancing blocks. The saved signer remains in Vault. Remove the temporary node before trying again.",
        );
      if (v.remote && child.exitCode === 98)
        throw Error(
          "A port on the VM was busy. Wait a moment and retry from Nodes.",
        );
      throw Error(
        participantJoins && data.bootstrap
          ? "Could not verify a signed peer and local block. The node was saved. Check its logs and retry from Nodes."
          : "Could not verify a founder connection and matching block. The node was saved. Check its launch.log and retry from Nodes.",
      );
    } catch (e) {
      await stop(name);
      throw e;
    }
  }
  return { act, list, close, install, entries, settings, free };
}
