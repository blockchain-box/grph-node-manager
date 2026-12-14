import { captureLogs, nodeLogs } from "./node-logs.mjs";
import {
  verifyServices,
  launchArgs,
  servicesFor,
  portsForServices,
} from "./node-services.mjs";
import { profileNodes } from "./profile-nodes.mjs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { createHash, X509Certificate } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  renameSync,
  mkdtempSync,
} from "node:fs";

import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";

const run = promisify(execFile);
const read = (p) => readFileSync(p, "utf8");
const write = (p, v) => writeFileSync(p, v, { mode: 0o600, flag: "wx" });
const hash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
// A release contains four independent templates. Pin the inputs shown for review.
export const profiles = {
  local: {
    label: "Local",
    evm: 39876,
    min: 1,
    max: 1,
    offset: -9000,
    inputs: "07f2bf2d3a2e8915cae4af09a5669e75c7db73e340f6d93e968690995898a639",
  },
  dev: {
    label: "Dev",
    evm: 19876,
    min: 1,
    max: 3,
    offset: 0,
    inputs: "8d260c33cd0a1c6533c673fd0e6429f3a0f37738edfc9ab899a69f53a4065714",
  },
  test: {
    label: "Testnet",
    evm: 29876,
    min: 4,
    max: 8,
    offset: 10000,
    inputs: "2377e460d671b49f39f480b636443fa5a7dee2d919e9862f40713fa1750f2475",
  },
  main: {
    label: "Mainnet rehearsal",
    evm: 9876,
    min: 2,
    max: 8,
    offset: 20000,
    inputs: "aa603c582e036d6cb653796ca4206614bc92b843e377484fbabf90e316933d84",
  },
};
const ports = {
  p2p: 36656,
  rpc: 36657,
  grpc: 19090,
  "evm-http": 38545,
  "evm-ws": 38546,
  rest: 11317,
  prometheus: 36660,
  history: 18787,
  faucet: 18000,
};
export function founders(names, network = "dev") {
  if (!Object.hasOwn(profiles, network)) throw Error("Unknown network.");
  const { min, max, offset } = profiles[network];
  if (
    !Array.isArray(names) ||
    names.length < min ||
    names.length > max ||
    names.some(
      (n) => typeof n !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(n),
    ) ||
    new Set(names).size !== names.length
  )
    throw Error(
      "Choose " +
        (min === max ? min : min + "–" + max) +
        " distinct validator names. Start with a lowercase letter and use lowercase letters, numbers or hyphens.",
    );
  return names.map((name, i) => ({
    name,
    ports: Object.fromEntries(
      Object.entries(ports).map(([k, v]) => [k, v + offset + 100 * i]),
    ),
  }));
}
async function available(port) {
  await new Promise((ok, fail) => {
    const s = createServer();
    s.once("error", () =>
      fail(
        Error(
          "Port " + port + " is busy. Stop the conflicting service and retry.",
        ),
      ),
    );
    s.listen(port, "127.0.0.1", () => s.close(ok));
  });
}
export function networkProfile({
  removeProfile,
  restoreNetwork,
  backupProfile,
  recovery,
  controls,
  assembleNetwork,
  explorer,
  solana,
  resources,
  network,
  folder,
  registry,
  issue,
  save,
  unlock,
  cloud,
  verifyManifest,
  joinSource,
  participantJoins = !!joinSource,
}) {
  const { evm, label, min, max } = profiles[network];
  const chain = "grph_" + evm + "-1";
  const local = network === "local",
    main = network === "main";
  const profileInfo = {
    serviceSelection: true,
    network,
    chain,
    evm,
    label,
    min,
    max,
    base: founders(
      Array.from({ length: min }, (_, i) => "n" + i),
      network,
    )[0].ports,
  };

  const dir = join(
      folder,
      network === "dev" ? "devnet" : "profiles/" + network,
    ),
    bundle = join(dir, "grph"),
    genesis = join(dir, "export/genesis.json"),
    state = join(dir, "network.json");
  const children = new Set();
  function record() {
    if (!existsSync(state)) return null;
    return validateRecord(JSON.parse(read(state)));
  }
  function validateRecord(data) {
    // Dev records from the original wizard predate the network field.
    if ((data.network ?? "dev") !== network)
      throw Error("Profile mismatch. Restore this network’s own record.");
    if (participantJoins && data.participant && data.bootstrap) {
      if (data.validators.length || !data.bootstrap.length)
        throw Error("Invalid participant network.");
      return data;
    }
    const expected = founders(
      data.validators.map((v) => v.name),
      network,
    );
    for (const [i, v] of expected.entries())
      if (
        Object.keys(v.ports).some(
          (key) => v.ports[key] !== data.validators[i].ports[key],
        )
      )
        throw Error("Profile port mismatch. Restore the original ports.");
    return data;
  }
  const persist = (data) => {
    const tmp = state + ".new";
    write(tmp, JSON.stringify(data));
    renameSync(tmp, state);
  };
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    NETWORK: network,
    GRPH_APPROVE_STAGE: network,
    ROLE: "validator",
    GRPH_FAUCET: "0",
    GRPHD: join(bundle, "bin/grphd"),
    GRPH_MANAGER: join(bundle, "bin/grph-network"),
    GRPH_REGISTRY: join(bundle, "config.yml"),
  };
  const home = (v) => join(dir, "validator-" + v.name);
  function environment(v, data) {
    return {
      ...env,
      GRPH_NODE_HOME: home(v),
      ...(main ? { GRPH_SIGNER_SOCKET: v.socket } : {}),
      GRPH_GENESIS: genesis,
      GRPH_GENESIS_SHA256: data.digest,
      GRPH_BOOTSTRAP_FROM_GENESIS: "1",
      GRPH_NODE_PORTS: JSON.stringify(v.ports),
      GRPH_PEERS:
        (participantJoins ? data.bootstrap?.join(",") : undefined) ??
        data.validators
          .filter((x) => x !== v)
          .map((x) => x.id + "@127.0.0.1:" + x.ports.p2p)
          .join(","),
    };
  }
  async function command(label, file, args, extra = {}) {
    try {
      return (
        await run(file, args, {
          cwd: dir,
          env: { ...env, ...extra },
          timeout: 90000,
          maxBuffer: 8 * 1024 * 1024,
        })
      ).stdout.trim();
    } catch {
      throw Error(
        "Could not complete " +
          label +
          ". Check the signed operator bundle, jq and OpenSSL, then retry.",
      );
    }
  }
  function releaseFiles(saved, signedNetwork = "local") {
    if (!registry)
      throw Error(
        "Open GRPH rehearsal to load the signed local operator bundle.",
      );
    const envelope =
      saved ?? JSON.parse(read(join(registry, "public/local/active.json")));
    const m = verifyManifest(
      envelope,
      read(join(registry, "local.pub")),
      signedNetwork,
    );
    const artifact =
      m.artifacts[
        process.platform +
          "-" +
          (process.arch === "x64" ? "amd64" : process.arch)
      ];
    if (!artifact || !/^[a-f0-9]{64}$/.test(artifact.sha256))
      throw Error("No signed bundle for this computer.");
    const archive = join(registry, "public/local", artifact.sha256 + ".tar.gz");

    return { m, artifact, archive, envelope };
  }
  async function installBundle(validators, artifact, archive, signed = false) {
    const copy = join(dir, "release.tar.gz");
    write(copy, readFileSync(archive));
    if (hash(copy) !== artifact.sha256)
      throw Error("Release checksum mismatch. Restore the signed archive.");
    if (signed) {
      const entries = (
        await command("release layout", "tar", ["-tzf", copy])
      ).split("\n");
      if (entries.includes("grph/bin/grphd"))
        await command("release extraction", "tar", ["-xzf", copy]);
      else {
        mkdirSync(bundle, { mode: 0o700 });
        await command("release extraction", "tar", [
          "-xzf",
          copy,
          "-C",
          bundle,
        ]);
      }
      rmSync(copy);
      for (const file of [
        "bin/grphd",
        "bin/grph-network",
        "scripts/operate.sh",
        "scripts/start.sh",
      ])
        if (!existsSync(join(bundle, file)))
          throw Error("The release lacks " + file);
      return;
    }
    await command("release extraction", "tar", ["-xzf", copy]);
    rmSync(copy);
    const profile = join(bundle, "networks", network);
    // Keep the balances, pools and migration details shown in the review
    // tied to the exact network inputs that were reviewed for this wizard.
    const inputs = createHash("sha256");
    for (const file of [
      "accounts",
      "tokens",
      "pools",
      "migration",
      "manifest",
      "network",
    ])
      inputs.update(readFileSync(join(profile, file + ".yml")));
    if (inputs.digest("hex") !== profiles[network].inputs)
      throw Error(
        "The network template has changed. Review the new allocations and policy before enabling it in this wizard.",
      );
    for (const [file, from, to] of [
      ["pools.yml", "39876:", evm + ":"],
      ["network.yml", "launch-ready: false", "launch-ready: true"],
    ]) {
      const path = join(profile, file);
      writeFileSync(path, read(path).replaceAll(from, to));
    }
    if (local) {
      const setup = join(bundle, "scripts/network-setup.sh");
      const source = read(setup);
      const marker = 'new_home "$dir" "grph-$stage"';
      if (!source.includes(marker))
        throw Error("Review the Local founder template.");
      writeFileSync(
        setup,
        source.replace(marker, 'new_home "$dir" "' + validators[0].name + '"'),
      );
    }
    if (main) {
      // The shipped Mainnet script otherwise listens on every interface.
      const script = join(bundle, "scripts/network-node.sh");
      const source = read(script);
      if (!source.includes("p2p_host=0.0.0.0"))
        throw Error("Review the Mainnet listener before rehearsing.");
      writeFileSync(
        script,
        source.replaceAll("p2p_host=0.0.0.0", "p2p_host=127.0.0.1"),
      );
    }
    const cfg = JSON.parse(
      await command("network settings", env.GRPH_MANAGER, [
        "resolve",
        env.GRPH_REGISTRY,
        network,
        "validator",
      ]),
    );
    const balance = cfg.base["validator-balance"],
      bond = cfg.base["validator-bond"];
    if (
      cfg["cosmos-chain-id"] !== chain ||
      balance !== "100000000000000000000000000agrph" ||
      bond !== "1000000000000000000000agrph"
    )
      throw Error(
        "The network profile has changed. Review the new chain and allocations before proceeding.",
      );

    return { balance, bond };
  }
  function startProcess(home, options, ca, cert, services) {
    const tls = mkdtempSync(join(home, ".tls-"));
    try {
      write(join(tls, "ca"), ca.cert);
      write(join(tls, "cert"), cert.cert);
      write(join(tls, "key"), cert.key);
      const child = spawn(
        join(bundle, "scripts/start.sh"),
        launchArgs(home, options, services),
        {
          cwd: bundle,
          env: {
            ...options,
            GRPH_ROLE: options.ROLE,
            GRPH_PEER_CA: join(tls, "ca"),
            GRPH_PEER_CERT: join(tls, "cert"),
            GRPH_PEER_KEY: join(tls, "key"),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      captureLogs(child, home);
      child.launchLog = join(home, "launch.log");
      child.on("error", () => {});
      child.once("close", () => rmSync(tls, { recursive: true, force: true }));
      return child;
    } catch (e) {
      rmSync(tls, { recursive: true, force: true });
      throw e;
    }
  }
  async function stopProcess(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Still stopping. Wait and retry.")),
        12000,
      );
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      if (child.remoteSession) child.stdin.end();
      else child.kill("SIGTERM");
    });
  }
  async function checkSolana(services) {
    if (!services?.solana) return;
    const help = await command("Solana capability check", env.GRPHD, [
      "start",
      "--help",
    ]);
    if (!help.includes("--grph.solana-rpc-listen"))
      throw Error(
        "This operator release predates standalone Solana RPC. Install a compatible release or leave Solana unchecked and use Start Solana RPC in Local node details.",
      );
  }
  const followers = profileNodes({
    checkSolana,
    recovery,
    resources,
    dir,
    folder,
    chain,
    network,
    base: profileInfo.base,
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
  });
  async function status(monitor = false) {
    const data = record() ?? joinSource?.rehearsal();
    if (!data)
      return { ...profileInfo, configured: !!registry, validators: [] };
    if (participantJoins) validateRecord(data);
    const validators = await Promise.all(
      data.validators.map(async (v) => {
        const child = [...children].find((c) => c.nodeName === v.name);
        const info = { ...v };
        try {
          const result = (
            await (
              await fetch("http://127.0.0.1:" + v.ports.rpc + "/status", {
                signal: AbortSignal.timeout(900),
                redirect: "error",
              })
            ).json()
          ).result;
          if (
            result.node_info.id === v.id &&
            result.node_info.network === chain &&
            (!main ||
              v.signerHash ===
                createHash("sha256")
                  .update(String(result.validator_info.pub_key?.value))
                  .digest("hex"))
          ) {
            info.votingPower = String(result.validator_info.voting_power);
            info.validatorAddress = result.validator_info.address;
            info.syncing = result.sync_info.catching_up;
            info.latestBlockTime = result.sync_info.latest_block_time;
            info.indexing = result.node_info.other?.tx_index;
            info.observedHeight = Number(result.sync_info.latest_block_height);
            if (Number(info.votingPower) > 0) info.height = info.observedHeight;
          }
        } catch {}
        if (monitor && !(participantJoins && data.participant))
          info.resources = await resources?.(
            home(v),
            data.remote,
            child,
            info.observedHeight !== undefined,
          );
        return info;
      }),
    );
    const external =
      !children.size && validators.some((v) => v.observedHeight !== undefined);
    return {
      ...data,
      ...(participantJoins ? { source: undefined } : {}),
      ...profileInfo,
      nodes: await followers.list(data, monitor),
      validators,
      external,
      running: children.size > 0 || external,
    };
  }
  async function view() {
    const data = await status(true);
    await controls?.(data);
    explorer?.annotate(data);
    solana?.annotate(data);
    return data;
  }
  // Closing this dashboard only closes its own children. Remote control is
  // reserved for explicit user actions, never shutdown or launch rollback.
  async function stop() {
    await solana?.stopAll();
    await explorer?.stopAll();
    await followers.close();
    await Promise.all([...children].map(stopProcess));
  }
  async function launch(
    data,
    vault,
    password,
    includeValidators,
    resumeMembers,
  ) {
    const credentials = vault[network];
    if (
      children.size ||
      !credentials.ca ||
      !data.expires ||
      Date.parse(data.expires) <= Date.now()
    )
      throw Error("Stop the network and issue valid certificates first.");
    for (const v of data.validators) {
      await checkSolana(v.services);
      if (
        !data.remote &&
        hash(join(home(v), "config/genesis.json")) !== data.digest
      )
        throw Error(
          "Validator genesis mismatch. Restore the original genesis.",
        );
      if (data.restoredFrom && !main) {
        const saved = vault.recoveries?.findLast(
          (r) => r.peer === v.id && r.digest === data.digest,
        );
        if (
          !saved ||
          saved.assigned?.peer !== v.id ||
          saved.id !== v.recoveryId
        )
          throw Error(
            "Restored founder no longer matches its Vault assignment.",
          );
        const { height, round, step, address } = saved;
        await recovery.installSigner(dir, home(v), {
          ids: [v.id],
          digest: data.digest,
          chain,
          verifyOnly: { height, round, step, address },
        });
      }
      for (const port of portsForServices(v.ports, v.services))
        await available(port);
    }
    let portConflict;
    try {
      for (const v of data.validators) {
        if (portConflict) break;
        const cert = credentials.peers.find((x) => x.name === v.name);
        const child = data.remote
          ? await cloud.run(data.remote, vault, v, data, credentials.ca, cert)
          : startProcess(
              home(v),
              environment(v, data),
              credentials.ca,
              cert,
              v.services,
            );
        child.nodeName = v.name;
        children.add(child);
        child.once("close", (code) => {
          children.delete(child);
          if (data.remote && code === 98) portConflict = v.name;
        });
      }
      if (
        resumeMembers?.length ||
        (includeValidators === true && data.restoredFrom)
      ) {
        const members = followers
          .entries(data)
          .filter(
            (n) =>
              n.role === "validator" &&
              (resumeMembers
                ? resumeMembers.includes(n.id)
                : n.recovery && !n.remote),
          );
        const results = await Promise.allSettled(
          members.map((n) =>
            followers.act(data, {
              action: "startNode",
              name: n.name,
              digest: data.digest,
              password,
              bootstrap: true,
            }),
          ),
        );
        const failed = results.find((r) => r.status === "rejected");
        if (failed) throw failed.reason;
      }
      let baseline;
      for (let i = 0; i < 60 && children.size === data.validators.length; i++) {
        await delay(1000);
        const current = await status();
        if (current.validators.every((v) => v.height > 0)) {
          if (!baseline) baseline = current.validators;
          else if (
            current.validators.every((v, i) => v.height > baseline[i].height)
          ) {
            await Promise.all(
              current.validators.map((v) => {
                const child = [...children].find((c) => c.nodeName === v.name);
                return verifyServices(
                  {
                    ...v,
                    services: data.validators.find(
                      (item) => item.name === v.name,
                    ).services,
                  },
                  () => resources(home(v), data.remote, child, true),
                );
              }),
            );
            if (children.size !== data.validators.length)
              throw Error("Validator exited while verifying services.");
            return;
          }
        }
      }
      if (portConflict)
        throw Error(
          "A port on " +
            data.remote.host +
            " was busy while starting " +
            portConflict +
            ". Wait a moment and retry launch. If this continues, check launch.log under ~/.grph-hosts/" +
            data.remote.workspace +
            " on the VM.",
        );
      throw Error(
        main
          ? "Check both signed transactions and ensure every external signer connects to its assigned socket with its own key. Launch stopped."
          : "Block production did not start on every validator. Check launch.log in each validator folder and try again.",
      );
    } catch (e) {
      await stop();
      throw e;
    }
  }
  // Pin the reviewed genesis before a participant can install any nodes.
  // Never reuse a founder directory or overwrite a different vault entry.
  async function adopt(candidate, password, credential, vault) {
    mkdirSync(join(dir, ".."), { recursive: true, mode: 0o700 });
    mkdirSync(dir, { mode: 0o700 });
    try {
      mkdirSync(join(dir, "export"), { mode: 0o700 });
      const files = await joinSource.prepare(candidate, dir, genesis);
      if (files.text) write(genesis, files.text);
      if (
        hash(genesis) !== candidate.digest ||
        JSON.parse(read(genesis)).chain_id !== chain
      )
        throw Error("The genesis does not match the selected network.");
      if (candidate.rehearsal) {
        const { m, artifact, archive } = releaseFiles();
        if (m.version !== candidate.version)
          throw Error("The release version differs from the founders.");
        await installBundle(candidate.validators, artifact, archive);
      } else {
        await installBundle([], files.artifact, files.archive, true);
        rmSync(files.archive);
      }
      const { manifest, ...recordData } = candidate;
      persist(recordData);
      vault[network] = {
        digest: candidate.digest,
        ca: credential.ca,
        followers: {},
      };
      save(vault, password);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  async function act(
    {
      action,
      names,
      operators,
      source,
      access,
      password,
      approved,
      confirmation,
      name,
      role,
      digest,
      target,
      missing,
      bootstrapFile,
      fingerprint,
      plan,
      services,
      id,
      ids,
      externalBackup,
      backupMode,
      recoveryId,
      logging,
      logDate,
      includeValidators,
      pause,
    },
    resumeMembers,
  ) {
    if (joinSource && action === "inspectRelease") {
      const {
        manifest,
        source: origin,
        ...preview
      } = await joinSource.inspect(source);
      return { ...profileInfo, ...preview, nodes: [] };
    }
    const participant =
      participantJoins && (record() ?? joinSource?.rehearsal())?.participant;
    if (
      participant &&
      ([
        "launch",
        "stop",
        "issue",
        "backupNetwork",
        "removeNetwork",
        "restoreNetwork",
      ].includes(action) ||
        recoveryId !== undefined)
    )
      throw Error("Participants can only manage their own joined nodes.");
    if (action === "nodeLogs") {
      const data = record();
      if (!id || !name || !digest || data?.digest !== digest)
        throw Error("Refresh Nodes and select this network again.");
      const matches = (v) => v.name === name && v.id === id;
      const founder = data.validators.find(matches);
      const member = !founder && followers.entries(data).find(matches);
      if ((!founder && !member) || (participant && founder))
        throw Error("Unknown node.");
      const remote = founder ? data.remote : member.remote;
      if (remote)
        return cloud.logs(remote, remote.connection ? unlock(password) : {}, {
          id,
          name,
          digest,
          logging,
          logDate,
        });
      return nodeLogs(
        founder ? home(founder) : join(dir, "followers", name, "home"),
        logging,
        logDate,
      );
    }
    if (action === "startSolana" || action === "stopSolana") {
      const data = await view();
      const node = data.nodes?.find((n) => n.id === id && n.name === name);
      if (!solana || !node || !digest || digest !== data.digest)
        throw Error("Refresh Nodes and select the Local network.");
      if (action === "startSolana") await solana.start(data, node, available);
      else await solana.stop(id);
      return view();
    }
    if (action === "startExplorer" || action === "stopExplorer") {
      const data = await view();
      const node = [
        ...(data.nodes ?? []),
        ...(participant ? [] : data.validators),
      ].find((v) => v.id === id && v.name === name);
      if (!explorer || !node || !digest || digest !== data.digest)
        throw Error("Refresh Nodes and select this network again.");
      if (action === "stopExplorer") await explorer.stop(id);
      else await explorer.start(data, node, dir, genesis, available);
      return view();
    }
    if (action === "backupNetwork" || action === "backupNode") {
      if (
        participant &&
        !(await status()).nodes.some((v) => v.name === name && v.id === id)
      )
        throw Error("Choose a joined node.");
      if (!backupProfile) throw Error("Back up from the Foundation dashboard.");
      return backupProfile(
        {
          folder,
          dir,
          network,
          view,
          unlock,
          save,
          password,
          cloud,
          participantJoins,
          act: (options) => act(options, options.resumeMembers),
        },
        { action, id, ids, name, digest, approved, pause },
      );
    }
    if (action === "restoreNetwork") {
      if (!restoreNetwork) throw Error("Restore requires Foundation.");
      await restoreNetwork(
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
        { password, id, digest, approved, confirmation, externalBackup },
      );
      return status();
    }
    if (action === "removeNode" || action === "removeNetwork") {
      if (explorer?.active(action === "removeNode" ? id : undefined))
        throw Error("Stop the explorer indexer before removing its data.");
      if (!removeProfile)
        throw Error("Removal requires a Foundation dashboard.");
      return removeProfile(
        { folder, dir, network, view, unlock, save, cloud },
        {
          action,
          id,
          ids,
          name,
          externalBackup,
          backupMode,
          approved,
          confirmation,
          digest,
          password,
        },
      );
    }
    if (action === "probeSSH" || action === "installSSH") {
      if (approved !== true || !target?.connection)
        throw Error(
          "Approve use of an existing login for a Vault connection first.",
        );
      const vault = unlock(password);
      return cloud.manageSSH(
        target,
        vault,
        { action, approved, bootstrapFile, fingerprint, plan },
        () => save(vault, password),
      );
    }
    if (action === "prepareHost" || action === "authorizeKey")
      return cloud.setup(
        target,
        target?.connection ? unlock(password) : undefined,
        { action, approved, missing, bootstrapFile, fingerprint },
      );
    if (action === "checkHost")
      return cloud.check(
        target,
        target?.connection ? unlock(password) : undefined,
      );
    if (["addNode", "startNode", "restartNode", "stopNode"].includes(action)) {
      if (
        participantJoins &&
        (typeof name !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(name))
      )
        throw Error("Choose a valid node name.");
      let credential;
      if (joinSource && action === "addNode" && !record()) {
        const candidate =
          joinSource.rehearsal() ?? (await joinSource.inspect(source));
        if (
          !digest ||
          digest !== candidate.digest ||
          (candidate.bootstrap && candidate.revision !== source?.revision)
        )
          throw Error(
            "The selected genesis or release changed. Review the network again.",
          );
        if (
          candidate.validators.some((v) => v.name === name) ||
          !["rpc", "archive", "sentry", "validator"].includes(role) ||
          (main && role === "validator") ||
          recoveryId !== undefined
        )
          throw Error("Choose a valid participant name and role.");
        if (candidate.bootstrap && approved !== true)
          throw Error("Confirm the reviewed signed release.");
        if (
          candidate.rehearsal &&
          !(await status()).validators.some((v) => v.height)
        )
          throw Error("Wait for a live founding validator.");
        servicesFor(role, services);
        const vault = unlock(password);
        if (vault[network])
          throw Error("Restore the existing Vault profile before joining.");
        credential = await joinSource.credential(candidate, name, access);
        await adopt(candidate, password, credential, vault);
      }
      const data = await status();
      if (!data.digest)
        throw Error(
          participantJoins
            ? "Join the selected network first."
            : "Create the network first.",
        );
      const routes = await controls?.(data);
      if (
        action === "startNode" &&
        data.nodes.some((n) => n.name === name && n.running)
      )
        throw Error("This node is already running. Use Restart.");
      if (action === "restartNode" || action === "stopNode") {
        const node = data.nodes.find((v) => v.name === name);
        if (node && digest === data.digest) {
          await solana?.stop(node.id);
          await explorer?.stop(node.id);
        }
      }
      await followers.act(
        participantJoins ? { ...data, source: record()?.source } : data,
        {
          provision: participantJoins && data.participant
            ? () => credential ?? joinSource.credential(data, name, access)
            : undefined,
          replaceCredential: !!access,
          stopExisting: routes?.members.get(name),
          recoveryId,
          approved,
          confirmation,
          services,
          action,
          name,
          role,
          password,
          digest,
          target,
        },
      );
      return controls ? view() : status();
    }
    if (controls && action === "stop") {
      const data = await status();
      if (!data.digest || digest !== data.digest)
        throw Error("The selected genesis changed. Refresh the network.");
      const routes = await controls(data);
      if (!data.canStop)
        throw Error(
          "Could not verify every running controller. Refresh Nodes before stopping.",
        );
      for (const end of routes.members.values()) await end();
      await stop();
      if (routes.founders) await routes.founders();
      return view();
    }
    if (record() && !children.size && (await status()).external)
      throw Error(
        controls
          ? "Stop this network in Network setup before changing it."
          : "This network is running in another console. Stop it before changing it.",
      );
    if (main && action === "launch" && confirmation !== "REHEARSE MAIN")
      throw Error("Type REHEARSE MAIN to confirm launch.");
    if (action === "stop") await stop();
    else if (assembleNetwork && action === "assemble" && approved === true)
      await assembleNetwork(
        {
          main,
          local,
          network,
          chain,
          folder,
          dir,
          bundle,
          genesis,
          home,
          env,
          founders,
          command,
          environment,
          releaseFiles,
          installBundle,
          unlock,
          save,
          cloud,
          read,
          write,
          hash,
          persist,
        },
        { names, password, operators, confirmation, target },
      );
    else if (action === "issue" || action === "launch") {
      const data = record(),
        vault = unlock(password);
      if (
        !data ||
        vault[network]?.digest !== data.digest ||
        hash(genesis) !== data.digest
      )
        throw Error("The vault and selected genesis must match.");
      if (action === "issue") {
        if (children.size)
          throw Error("Stop validators before renewing certificates.");
        const credentials = vault[network];
        credentials.peers = data.validators.map((v) => {
          const pair = issue(
            folder,
            credentials.ca,
            v.name,
            network + "-founder",
          );
          credentials.ca = pair.ca;
          return { name: v.name, ...pair.peer };
        });
        data.expires = new X509Certificate(credentials.peers[0].cert).validTo;
        save(vault, password);
        persist(data);
      } else if (approved === true) {
        if (
          services !== undefined &&
          (!Array.isArray(services) ||
            services.length !== data.validators.length)
        )
          throw Error("Choose services for each validator.");
        data.validators.forEach((v, i) => {
          v.services = servicesFor(
            "validator",
            services === undefined ? v.services : services[i],
          );
        });
        await launch(data, vault, password, includeValidators, resumeMembers);
        persist(data);
      } else throw Error("Confirm launch first.");
    } else throw Error("Review and confirm the network settings first.");
    return status();
  }
  function publicGenesis() {
    const data = record();
    if (!data || hash(genesis) !== data.digest)
      throw Error("No verified network genesis is available.");
    return { text: read(genesis) };
  }
  // Invoked only inside the SSH worker. No signing key leaves the server.
  async function installMember(data, v, text) {
    const { m, artifact, archive } = releaseFiles(
      undefined,
      participantJoins && data.bootstrap ? network : "local",
    );
    if (m.version !== data.version || JSON.parse(text).chain_id !== chain)
      throw Error("GRPH release or chain differs from the profile.");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await installBundle(
      data.validators,
      artifact,
      archive,
      participantJoins && !!data.bootstrap,
    );
    mkdirSync(join(dir, "export"));
    write(genesis, text);
    if (hash(genesis) !== data.digest)
      throw Error("GRPH genesis digest mismatch.");
    persist(data);
    await followers.install(v, data);
    return v.id;
  }
  async function runPrepared(input, peers) {
    const data = record();
    if (data.digest !== input.digest || hash(genesis) !== data.digest)
      throw Error("GRPH genesis mismatch.");
    const v = (input.member ? followers.entries(data) : data.validators).find(
      (x) => x.name === input.name,
    );
    if (!v) throw Error("GRPH node not installed on this host.");
    const opts = input.member
      ? followers.settings(v, data)
      : environment(v, data);
    if (peers.length) opts.GRPH_PEERS = peers.join(",");
    if (hash(join(opts.GRPH_NODE_HOME, "config/genesis.json")) !== data.digest)
      throw Error("GRPH node genesis mismatch.");
    const selected = servicesFor(opts.ROLE, input.services);
    await followers.free(v.ports, selected);
    return startProcess(
      opts.GRPH_NODE_HOME,
      opts,
      { cert: input.ca },
      input.cert,
      selected,
    );
  }
  return {
    references() {
      const data = record();
      if (data) return { remote: data.remote, nodes: followers.entries(data) };
    },
    usesConnection(id) {
      const data = record();
      return (
        !!data &&
        (data.remote?.connection === id ||
          followers.entries(data).some((n) => n.remote?.connection === id))
      );
    },
    installMember,
    runPrepared,
    status: view,
    act,
    stop,
    publicGenesis,
    created: () => existsSync(state),
  };
}
