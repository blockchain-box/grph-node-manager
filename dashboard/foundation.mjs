import { localSolana } from "./solana-service.mjs";
import { explorerService } from "./explorer-service.mjs";
import { backupCatalog, detachBackup } from "./backup-removal.mjs";
import {
  backupProfile,
  backupInstallation,
  nodeCopies,
  restoreNodeCopy,
} from "./on-demand-backup.mjs";
import { networkChoices, restoreNetwork } from "./network-recovery.mjs";
import {
  archiveSigner,
  prepareRecovery,
  claimRecovery,
  persist,
  recoveryList,
  restoreValidator,
} from "./validator-recovery.mjs";
import { ownedFile, snapshot } from "./signing-files.mjs";
import { installSigner, stoppedHomes } from "./removal-guard.mjs";
import { removalBackup, removeProfile } from "./profile-removal.mjs";
import { vaultInventory } from "./vault-inventory.mjs";
import { resources } from "./node-resources.mjs";
import { createSshKeys } from "./cloud-keys.mjs";
import { connection, lookup, servers, summaries } from "./cloud-accounts.mjs";
import { cloudHost } from "./cloud-host.mjs";
import { networkProfile, profiles } from "./network-profile.mjs";
import { execFileSync } from "node:child_process";
import {
  createHash,
  randomBytes,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import {
  existsSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
  openSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  renameSync,
  rmSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  installedProfile,
  fetchManifest,
  verifyManifest,
} from "@grph-net/node-manager";

const validName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/;
const read = (file) => readFileSync(file, "utf8");
const write = (file, data) =>
  writeFileSync(file, data, { mode: 0o600, flag: "wx", flush: true });
const hash = (data) => createHash("sha256").update(data).digest("hex");
function issue(folder, ca, name, stage = "local") {
  const temp = mkdtempSync(join(folder, ".issue-"));
  function ssl(...args) {
    return execFileSync("openssl", args, {
      cwd: temp,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10000,
    });
  }
  const key = [
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
  ];
  try {
    if (!ca) {
      ssl(
        "req",
        "-x509",
        ...key,
        "-keyout",
        "ca.key",
        "-out",
        "ca.crt",
        "-days",
        "1825",
        "-subj",
        "/CN=GRPH " + stage + " peer authority",
        "-addext",
        "basicConstraints=critical,CA:TRUE,pathlen:0",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
      );
      ca = {
        key: read(join(temp, "ca.key")),
        cert: read(join(temp, "ca.crt")),
      };
    } else {
      write(join(temp, "ca.key"), ca.key);
      write(join(temp, "ca.crt"), ca.cert);
    }
    ssl(
      "req",
      "-new",
      ...key,
      "-keyout",
      "peer.key",
      "-out",
      "peer.csr",
      "-subj",
      "/CN=" + name,
    );
    write(
      join(temp, "extensions"),
      "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth,serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n",
    );
    ssl(
      "x509",
      "-req",
      "-in",
      "peer.csr",
      "-CA",
      "ca.crt",
      "-CAkey",
      "ca.key",
      "-set_serial",
      "0x" + randomBytes(16).toString("hex"),
      "-days",
      "90",
      "-extfile",
      "extensions",
      "-out",
      "peer.crt",
    );
    for (const purpose of ["sslserver", "sslclient"])
      ssl("verify", "-CAfile", "ca.crt", "-purpose", purpose, "peer.crt");
    return {
      ca,
      peer: {
        key: read(join(temp, "peer.key")),
        cert: read(join(temp, "peer.crt")),
      },
    };
  } catch {
    throw Error(
      "Certificate creation failed. Check OpenSSL and the local certificate authority.",
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function createFoundation({
  rootDirectory,
  encryptSecrets,
  decryptSecrets,
  createPageActions,
  createJoinSource,
  downloadArtifact,
  assembleNetwork,
  resolveControls,
}) {
  const runtimeDirectory = join(rootDirectory, ".runtime");
  const ssh = createSshKeys(runtimeDirectory);
  const participantJoins = !!createJoinSource;
  return function foundation({
    home = homedir(),
    registry = process.env.GRPH_LOCAL_REGISTRY,
    manage,
    controllers,
  }) {
    const pageActions = createPageActions?.();
    const inventoryFor = (data, id) =>
      vaultInventory(data, networks, id, participantJoins);
    const root = join(home, ".grph-nodes");
    const folder = join(home, ".grph-foundation");
    const file = join(folder, "vault.enc");
    // A ceremony may overlap a vault change in an older, still-running console.
    const revisions = new WeakMap();
    function save(data, password, first = false) {
      const encrypted = encryptSecrets(data, password);
      if (first) return write(file, encrypted);
      if (revisions.get(data) !== hash(readFileSync(file)))
        throw Error(
          "The shared vault changed in another console. Unlock it again and retry.",
        );
      const tmp = join(folder, randomUUID() + ".tmp");
      write(tmp, encrypted);
      renameSync(tmp, file);
      revisions.set(data, hash(encrypted));
      if (data.recoveries?.length) {
        const fd = openSync(folder, "r");
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      }
    }
    function unlock(password) {
      if (typeof password !== "string" || !password)
        throw Error("Enter your vault passphrase.");
      try {
        const encrypted = readFileSync(file);
        const data = decryptSecrets(encrypted, password);
        revisions.set(data, hash(encrypted));
        return data;
      } catch {
        throw Error(
          "Cannot unlock this vault. Check the passphrase and vault file.",
        );
      }
    }
    async function inventory(network) {
      if (!["local", "dev", "test", "main"].includes(network))
        throw Error("Unknown network.");
      const dir = join(root, network);
      const nodes = [];
      if (existsSync(dir))
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isDirectory() || !validName.test(entry.name)) continue;
          const name = entry.name;
          try {
            const profile = await installedProfile(network, name, root);
            if (!profile) continue;
            const meta = JSON.parse(read(join(dir, name, "node.json")));
            const genesis = hash(
              readFileSync(join(dir, name, "home/config/genesis.json")),
            );
            const haltFile = join(dir, name, "home/data/upgrade-info.json");
            const halt = existsSync(haltFile) ? JSON.parse(read(haltFile)) : null;
            const active = join(dir, name, "home/.active-grphd");
            const applied =
              halt &&
              existsSync(active) &&
              lstatSync(active).isSymbolicLink() &&
              readlinkSync(active) === join("upgrades", halt.name, "grphd");
            nodes.push({
              name,
              applied: applied ? halt.name : null,
              ...profile,
              externalSigner: !!meta.signerSocket,
              genesis,
              consistent: genesis === meta.genesisSha256,
              tls: !!meta.peerTls,
              managed:
                meta.peerTls?.key?.startsWith(join(folder, "runtime") + "/") ||
                false,
              halt:
                halt && !applied
                  ? { name: halt.name, height: halt.height }
                  : null,
            });
          } catch {
            nodes.push({ name, incomplete: true });
          }
        }
      return {
        nodes,
        vault: existsSync(file),
        configured: !!registry && (participantJoins || network === "local"),
      };
    }
    async function release() {
      if (!registry)
        throw Error("Use the rehearsal launcher to connect the local registry.");
      const manifestUrl = "https://127.0.0.1:8443/local/active.json";
      const publicKey = read(join(registry, "local.pub")).trim();
      if (publicKey.includes("PRIVATE"))
        throw Error("Expected a release public key.");
      const manifest = await fetchManifest(manifestUrl, publicKey, "local");
      return {
        manifestUrl,
        publicKey,
        version: manifest.version,
        genesis: manifest.genesis.sha256,
        platforms: Object.keys(manifest.artifacts),
        peers: manifest.peers.length,
        native:
          process.platform +
          "-" +
          (process.arch === "x64" ? "amd64" : process.arch),
      };
    }
    function inventoryView(data) {
      return {
        backups: backupCatalog(data, networks),
        nodeCopies: nodeCopies(folder, data),
        networkCopies: Object.keys(networks).flatMap((network) =>
          networkChoices(data, network, true).map((c) => ({
            ...c,
            network,
            occupied: networks[network].created(),
          })),
        ),
        recoveries: recoveryList(data),
        entries: inventoryFor(data).entries,
        revision: revisions.get(data),
        secrets: data.secrets.map(({ name, created, usage }) => ({
          name,
          created,
          usage,
        })),
        peers: data.peers.map(({ name, cert }) => {
          const x = new X509Certificate(cert);
          return { name, expires: x.validTo, fingerprint: x.fingerprint256 };
        }),
      };
    }
    async function vault(input) {
      const { action, password, name } = input;
      if (action === "cloudKeyOptions") return ssh.keyOptions();
      if (action === "create") {
        if (typeof password !== "string" || password.trim().length < 14)
          throw Error("Use at least 14 characters for the passphrase.");
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        if (!lstatSync(folder).isDirectory() || lstatSync(folder).mode & 0o077)
          throw Error("The vault folder must be private to your user.");
        if (existsSync(file))
          throw Error("A vault already exists. Unlock it with your passphrase.");
        save({ secrets: [], peers: [] }, password, true);
        return { created: true };
      }
      if (action === "backupInstallation")
        return backupInstallation(
          {
            folder,
            root,
            inventory,
            manage,
            unlock,
            save,
            password,
            network: input.network,
          },
          input,
        );
      if (action === "removeInstallation") {
        const { network, digest } = input;
        const saved = existsSync(file) ? unlock(password) : null;
        if (typeof name !== "string" || !validName.test(name))
          throw Error(
            "Confirm the exact installation name and permanent data loss.",
          );
        const mode = removalBackup(input, network + "/" + name);
        const record = (await inventory(network)).nodes.find(
          (n) => n.name === name,
        );
        if (!record?.consistent || record.genesis !== digest)
          throw Error("Verify the selected installation before removing it.");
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
        if (
          !entry ||
          entry.name !== name ||
          entry.network !== network ||
          entry.loaded
        )
          throw Error("Stop the selected installation before removing it.");
        const peer =
          network === "local" && saved?.peers.find((item) => item.name === name);
        const { inspectLocal, removeLocal } = await import(
          new URL("local-reset.js", import.meta.resolve("@grph-net/node-manager"))
        );
        const dir = peer && join(folder, "runtime", hash(peer.cert));
        const runtime =
          dir && existsSync(dir) ? await inspectLocal(dir, true) : undefined;
        if (!saved && mode !== "none")
          throw Error("Create a vault or choose no backup.");
        if (entry.role === "validator" && input.validatorExit !== true)
          throw Error("Confirm validator exit.");
        if (entry.dir !== join(root, network, name))
          throw Error("Unexpected registry installation path.");
        const { lockedCleanup } = await import(
          new URL(
            "cleanup-host.js",
            import.meta.resolve("@grph-net/node-manager"),
          )
        );
        const nodeHome = join(entry.dir, "home");
        await stoppedHomes(
          entry.dir,
          [nodeHome],
          async () => {
            if (mode === "none") return lockedCleanup(entry, false);
            const files = snapshot(nodeHome, digest, record.externalSigner);
            if (
              !files &&
              (network !== "main" ||
                (entry.role === "validator" && input.externalBackup !== true))
            )
              throw Error("Verify your external signer backup.");
            const backup =
              files &&
              archiveSigner(
                saved,
                {
                  network,
                  digest,
                  genesis: ownedFile(
                    nodeHome,
                    "config/genesis.json",
                    128 * 1024 * 1024,
                  ),
                },
                { name, role: entry.role },
                files,
              );
            persist(saved, password, save, unlock);
            await lockedCleanup(entry, false);
            if (backup) backup.ready = true;
          },
          "operator",
        );
        if (peer) {
          saved.archives ??= [];
          saved.archives.push({
            network,
            name: "registry / " + name,
            digest,
            removed: new Date().toISOString(),
            credentials: { peers: [peer] },
          });
          saved.peers = saved.peers.filter((item) => item !== peer);
        }
        if (peer || mode !== "none") save(saved, password);
        if (runtime) await removeLocal(runtime);
        return { removed: name };
      }
      const data = unlock(password);
      if (pageActions?.supports(action))
        return pageActions.execute(data, input, () => save(data, password));
      if (action === "restoreNodeCopy")
        return restoreNodeCopy(folder, data, input, save);
      if (action === "restoreValidator")
        return restoreValidator(folder, data, input);
      if (action === "networkChoices") return networkChoices(data, input.network);
      if (action === "validatorChoices") {
        const { network, digest } = input;
        if (
          !["local", "dev", "test"].includes(network) ||
          !digest ||
          data[network]?.digest !== digest
        )
          throw Error("Choose a live network matching this vault.");
        return recoveryList(data).filter(
          (r) =>
            r.network === network &&
            r.digest === digest &&
            r.available &&
            (!r.role || r.role === "validator") &&
            !existsSync(join(folder, "recovery", r.id)),
        );
      }
      if (action === "removeBackup") {
        if (input.revision !== revisions.get(data))
          throw Error("Vault changed. Lock the inventory and review it again.");
        const cleanup = detachBackup(data, networks, input, folder);
        const inventory = inventoryView(data);
        save(data, password);
        return {
          ...inventory,
          revision: revisions.get(data),
          cleanupPending: !cleanup(),
        };
      }
      if (action === "removeInventory") {
        const { ids, revision, approved, confirmation } = input;
        if (
          approved !== true ||
          confirmation !== "REMOVE" ||
          !Array.isArray(ids) ||
          !ids.length ||
          new Set(ids).size !== ids.length
        )
          throw Error("Review the selected credentials and confirm removal.");
        if (revision !== revisions.get(data))
          throw Error("Vault changed. Lock the inventory and review it again.");
        const { targets } = inventoryFor(data);
        if (ids.some((id) => !targets.has(id)))
          throw Error(
            "An item is in use, protected or unavailable. Refresh the inventory.",
          );
        for (const id of ids) targets.get(id)();
        // Build metadata before committing so a bad record cannot turn a
        // successful deletion into an error during an inventory refresh.
        const inventory = inventoryView(data);
        save(data, password);
        return {
          ...inventory,
          revision: revisions.get(data),
          removed: ids.length,
        };
      }
      if (action === "revealEntry") {
        if (typeof input.id !== "string") throw Error("Select a vault entry.");
        return inventoryFor(data, input.id);
      }
      if (action === "cloudList") return summaries(data);
      if (action === "cloudServers") return servers(lookup(data, input.id));
      if (action === "cloudSave" || action === "cloudRemove") {
        const old = input.id ? lookup(data, input.id) : undefined;
        data.cloud ??= [];
        if (action === "cloudRemove") {
          if (!old) throw Error("Choose a connection.");
          const { targets, cloudTargets } = inventoryFor(data);
          const remove = targets.get(cloudTargets.get(old.id));
          if (!remove)
            throw Error(
              "A network or node still uses this connection or its usage cannot be verified. Update its credentials instead.",
            );
          remove();
        } else {
          const next = connection(input, old, ssh);
          if (data.cloud.some((c) => c.name === next.name && c.id !== next.id))
            throw Error("Choose a unique connection name.");
          if (old) data.cloud[data.cloud.indexOf(old)] = next;
          else data.cloud.push(next);
        }
        save(data, password);
        return summaries(data);
      }
      if (action === "backup")
        return {
          archive: readFileSync(file).toString("base64"),
          extraFolder:
            data.snapshots?.some((a) => a.full.external) ||
            data.archives?.some((a) => a.full?.external)
              ? join(folder, "network-data")
              : undefined,
        };
      if (action === "rekey") {
        if (
          typeof input.next !== "string" ||
          input.next.trim().length < 14 ||
          input.next === password
        )
          throw Error("Choose a different passphrase of at least 14 characters.");
        save(data, input.next);
        return { changed: true };
      }
      if (action === "list") return inventoryView(data);
      if (typeof name !== "string" || !validName.test(name))
        throw Error("Use a name with letters, digits, hyphens or underscores.");
      if (action === "generate" || action === "store") {
        if (data.secrets.some((item) => item.name === name))
          throw Error("That secret already exists. Choose a new name.");
        const value =
          action === "generate"
            ? randomBytes(32).toString("base64url")
            : input.value;
        if (
          typeof value !== "string" ||
          !value.trim() ||
          value.length > 8192 ||
          value.includes("PRIVATE KEY")
        )
          throw Error("Enter a token or password. Keep signing keys offline.");
        const usage =
          typeof input.usage === "string"
            ? input.usage.trim().slice(0, 160)
            : undefined;
        data.secrets.push({
          name,
          value,
          usage,
          created: new Date().toISOString(),
        });
        save(data, password);
        return { saved: true };
      }
      if (action === "reveal") {
        const secret = data.secrets.find((item) => item.name === name);
        if (!secret) throw Error("Unknown secret.");
        return { value: secret.value };
      }
      if (
        input.network !== "local" ||
        !(await installedProfile("local", name, root))
      )
        throw Error("Choose an installed Local node.");
      const peer = data.peers.find((item) => item.name === name);
      if (action === "issue" || action === "renew") {
        if (!!peer !== (action === "renew"))
          throw Error("Check the certificate list before issuing or renewing.");
        const issued = issue(folder, data.ca, name);
        data.ca = issued.ca;
        if (peer) Object.assign(peer, issued.peer);
        else data.peers.push({ name, ...issued.peer });
        save(data, password);
        return { expires: new X509Certificate(issued.peer.cert).validTo };
      }
      if (action === "start") {
        if (
          !peer ||
          Date.parse(new X509Certificate(peer.cert).validTo) <= Date.now()
        )
          throw Error("Issue a valid certificate for this node first.");
        const record = (await inventory("local")).nodes.find(
          (n) => n.name === name,
        );
        if (!record?.consistent || record.halt || (record.tls && !record.managed))
          throw Error(
            "Check the genesis, upgrade halt and existing certificate settings before starting.",
          );
        const runtime = join(folder, "runtime");
        mkdirSync(runtime, { recursive: true, mode: 0o700 });
        const dir = join(runtime, hash(peer.cert));
        const firstUse = !existsSync(dir);
        if (firstUse) mkdirSync(dir, { mode: 0o700 });
        if (!lstatSync(dir).isDirectory() || lstatSync(dir).mode & 0o077)
          throw Error("Check the permissions of the node credential folder.");
        const peerTls = {
          ca: join(dir, "ca.crt"),
          cert: join(dir, "peer.crt"),
          key: join(dir, "peer.key"),
        };
        for (const [path, contents] of [
          [peerTls.ca, data.ca.cert],
          [peerTls.cert, peer.cert],
          [peerTls.key, peer.key],
        ]) {
          if (firstUse) write(path, contents);
          else if (
            !lstatSync(path).isFile() ||
            lstatSync(path).mode & 0o077 ||
            read(path) !== contents
          )
            throw Error("Runtime files changed. Check the node before starting.");
        }
        return manage({ network: "local", name, action: "start", peerTls });
      }
      throw Error("Unknown vault action.");
    }
    const networks = Object.fromEntries(
      Object.keys(profiles).map((network) => [
        network,
        networkProfile({
          explorer: explorerService({ rootDirectory, runtimeDirectory }),
          solana: network === "local" ? localSolana(runtimeDirectory) : undefined,
          removeProfile,
          restoreNetwork,
          backupProfile,
          recovery: { prepareRecovery, claimRecovery, installSigner },
          assembleNetwork,
          controls: controllers && resolveControls && ((data) => resolveControls(data, controllers)),
          resources,
          network,
          folder,
          registry,
          issue,
          save,
          unlock,
          verifyManifest,
          joinSource: createJoinSource?.({ network, folder, registry, issue }),
          cloud: cloudHost(registry, network, { ssh, runtimeDirectory, downloadArtifact }),
        }),
      ]),
    );
    return {
      inventory,
      release,
      vault,
      networks,
      devnet: networks.dev,
    };
  };
}
