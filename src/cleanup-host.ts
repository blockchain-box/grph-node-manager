import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  lstat,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join, resolve, dirname } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);
const networks = ["local", "dev", "test", "main"];
const valid = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export type Scope = "reset" | "node" | "infrastructure" | "network" | "factory";
export type Selection = { scope: Scope; network: string; name: string };
export type HostOperation = Selection & { fingerprint?: string };
const info = (file: string) =>
  lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });

async function owned(path: string, directory = true) {
  const stat = await lstat(path);
  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    stat.uid !== process.getuid?.()
  )
    throw Error(
      "Expected an owned, unlinked " +
        (directory ? "directory" : "file") +
        " at " +
        path,
    );
  return [stat.dev, stat.ino, stat.birthtimeMs];
}

async function service(dir: string, network: string, name: string) {
  const mac = process.platform === "darwin";
  const unit = mac
    ? "net.grph." + network + "." + name
    : "grph-" + network + "-" + name + ".service";
  const tool = mac ? "launchctl" : "systemctl";
  const args = mac
    ? ["print", "gui/" + process.getuid?.() + "/" + unit]
    : [
        "--user",
        "show",
        unit,
        "--property=LoadState,WorkingDirectory,ActiveState",
      ];
  let stdout: string;
  try {
    stdout = (await exec(tool, args, { timeout: 10000 })).stdout;
  } catch (e) {
    const message = (e as { stderr?: string }).stderr ?? "";
    if (mac && /Could not find service/.test(message))
      return { unit, loaded: false };
    throw Error(
      "Cannot verify " +
        unit +
        ". Check the user service manager before removing files.",
    );
  }
  if (!mac && /^LoadState=not-found$/m.test(stdout))
    return { unit, loaded: false };
  const expected = join(dir, "operator");
  if (
    mac
      ? !stdout.includes(join(expected, "scripts/operate.sh"))
      : !stdout.split("\n").includes("WorkingDirectory=" + expected)
  )
    throw Error("The service belongs to another installation: " + unit);
  return { unit, loaded: true };
}

async function inspect(
  dir: string,
  network: string,
  name: string,
  reset: boolean,
) {
  await owned(dirname(dirname(dir)));
  await owned(dirname(dir));
  const identity = await owned(dir);
  const home = join(dir, "home");
  for (const path of [
    "home",
    "home/config",
    "home/data",
    "operator",
    "operator/bin",
  ])
    await owned(join(dir, path));
  for (const path of [
    "node.json",
    "home/config/genesis.json",
    "home/config/node_key.json",
    "home/joined-network",
    "home/.stage-managed",
    "operator/bin/grph-network",
  ])
    await owned(join(dir, path), false);
  if (await info(home + ".run-lock")) await owned(home + ".run-lock", false);
  const helper = await lstat(join(dir, "operator/bin/grph-network"));
  const raw = await readFile(join(dir, "node.json"), "utf8");
  const node = JSON.parse(raw);
  if (
    node.network !== network ||
    node.name !== name ||
    !["validator", "sentry", "rpc", "archive"].includes(node.role) ||
    node.genesisSha256 !==
      hash(await readFile(join(home, "config/genesis.json")))
  )
    throw Error("Cannot verify this GRPH installation: " + dir);
  const keys = [hash(await readFile(join(home, "config/node_key.json")))];
  const signer = join(home, "config/priv_validator_key.json");
  if (await info(signer)) {
    await owned(signer, false);
    keys.push(hash(await readFile(signer)));
  }
  const data = join(home, "data");
  const state = join(data, "priv_validator_state.json");
  if (reset) {
    if (
      (await info(join(home, ".active-grphd"))) ||
      (await info(join(data, "upgrade-info.json")))
    )
      throw Error(
        "An upgraded home needs a version-aware replay. Reset cancelled.",
      );
    await owned(join(home, "config/config.toml"), false);
    if (node.role === "validator" && !node.signerSocket) {
      await owned(state, false);
      if (keys.length !== 2) throw Error("Missing local validator identity");
    }
  }
  const paths = reset
    ? (await readdir(data))
        .sort()
        .filter((file) =>
          /^(?:[a-zA-Z0-9_-]+\.db|cs\.wal|snapshots|tx_index)$/.test(file),
        )
        .map((file) => join(data, file))
    : [dir];
  if (reset && !paths.length) throw Error("No chain data to reset on " + name);
  const config = reset
    ? hash(await readFile(join(home, "config/config.toml")))
    : "";
  return {
    network,
    name,
    role: node.role as string,
    dir,
    paths,
    identity,
    binding: hash(
      JSON.stringify([
        hash(raw),
        keys,
        config,
        helper.dev,
        helper.ino,
        helper.ctimeMs,
      ]),
    ),
    ...(await service(dir, network, name)),
  };
}

async function inventory(op: Selection) {
  const { scope, network, name } = op;
  const bulk = scope === "network" || scope === "factory";
  if (
    !networks.includes(network) ||
    !["reset", "node", "infrastructure", "network", "factory"].includes(
      scope,
    ) ||
    (!bulk && (typeof name !== "string" || !valid.test(name)))
  )
    throw Error("Invalid cleanup scope or node");
  const root = resolve(homedir(), ".grph-nodes");
  const nodes = [];
  if (await info(root)) {
    await owned(root);
    for (const stage of scope === "factory" || scope === "infrastructure"
      ? networks
      : [network]) {
      const parent = join(root, stage);
      if (!(await info(parent))) continue;
      await owned(parent);
      for (const id of (await readdir(parent)).sort()) {
        if (!bulk && scope !== "infrastructure" && id !== name) continue;
        if (!valid.test(id))
          throw Error("Unrecognized entry in " + parent + ": " + id);
        nodes.push(
          await inspect(join(parent, id), stage, id, scope === "reset"),
        );
      }
    }
  }
  if (!bulk && !nodes.length)
    throw Error("No managed GRPH node with that name on this host.");
  if (
    scope === "infrastructure" &&
    (nodes.length !== 1 ||
      nodes[0].network !== network ||
      nodes[0].name !== name)
  )
    throw Error(
      "Dedicated VM removal requires exactly one managed node with the selected identity.",
    );
  // A bind mount inside a node home could otherwise remove files outside it.
  if (nodes.length) {
    const mounts =
      process.platform === "linux"
        ? (await readFile("/proc/self/mountinfo", "utf8"))
            .split("\n")
            .map((line) =>
              line
                .split(" ")[4]
                ?.replace(/\\([0-7]{3})/g, (_, octal) =>
                  String.fromCharCode(parseInt(octal, 8)),
                ),
            )
        : (await exec("/sbin/mount", [])).stdout
            .split("\n")
            .map((line) => line.match(/ on (.+) \(/)?.[1]);
    for (const { dir } of nodes) {
      if (mounts.some((m) => m === dir || m?.startsWith(dir + "/")))
        throw Error("Unmount storage inside " + dir + " before cleanup.");
    }
  }
  const result = { host: hostname(), root, nodes };
  return { ...result, fingerprint: hash(JSON.stringify([scope, result])) };
}

type Entry = Awaited<ReturnType<typeof inspect>>;

// Called only by the signed operator's lock helper, while holding the same lock as serve.
export async function lockedCleanup(entry: Entry, reset: boolean) {
  const { dir, network, name } = entry;
  const check = await inspect(dir, network, name, reset);
  if (
    check.loaded ||
    JSON.stringify({ ...check, loaded: entry.loaded }) !== JSON.stringify(entry)
  )
    throw Error("Node or service changed. Review again.");
  if (reset) {
    const config = join(dir, "home/config/config.toml");
    const original = await readFile(config, "utf8");
    const updated = original.replace(
      /(^\[statesync\][^\n]*\n(?:(?!\[)[^\n]*\n)*?^\s*enable\s*=\s*)true\b/m,
      "$1false",
    );
    if (
      !/^\[statesync\][^\n]*\n(?:(?!\[)[^\n]*\n)*?^\s*enable\s*=\s*false\b/m.test(
        updated,
      )
    )
      throw Error(
        "Cannot confirm block replay configuration. No data removed.",
      );
    if (original !== updated) {
      const tmp = config + ".grph-reset";
      await writeFile(tmp, updated, { flag: "wx", mode: 0o600 });
      await rename(tmp, config);
    }
    const meta = join(dir, "node.json");
    const node = JSON.parse(await readFile(meta, "utf8"));
    if (node.sync !== "block") {
      await writeFile(
        meta + ".reset",
        JSON.stringify({ ...node, sync: "block" }),
        { flag: "wx", mode: 0o600 },
      );
      await rename(meta + ".reset", meta);
    }
  }
  for (const path of check.paths) {
    await rm(path, { recursive: true, maxRetries: 2 });
    if (await info(path)) throw Error("Removal incomplete: " + path);
  }
}

async function remove(entry: Entry, reset: boolean) {
  const { dir, network, name, unit, loaded } = entry;
  if (loaded) {
    const mac = process.platform === "darwin";
    if (!(await service(dir, network, name)).loaded)
      throw Error("Service changed. Preview again.");
    await exec(
      mac ? "launchctl" : "systemctl",
      mac ? ["remove", unit] : ["--user", "stop", unit],
      { timeout: 90000 },
    );
    for (let i = 0; i < 30 && (await service(dir, network, name)).loaded; i++)
      await delay(250);
  }
  const run =
    "import {lockedCleanup} from " +
    JSON.stringify(import.meta.url) +
    '; await lockedCleanup(JSON.parse(process.argv[1]),process.argv[2]==="reset")';
  await exec(
    join(dir, "operator/bin/grph-network"),
    [
      "lock",
      join(dir, "home.run-lock"),
      process.execPath,
      "--input-type=module",
      "-e",
      run,
      JSON.stringify(entry),
      reset ? "reset" : "delete",
    ],
    {
      env: {
        HOME: homedir(),
        PATH: process.env.PATH,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
      },
      timeout: 600000,
    },
  );
  for (const path of entry.paths)
    if (await info(path)) throw Error("Removal incomplete: " + path);
  if (reset) {
    await owned(join(dir, "home/config/node_key.json"), false);
    if (
      entry.role === "validator" &&
      !JSON.parse(await readFile(join(dir, "node.json"), "utf8")).signerSocket
    )
      await owned(join(dir, "home/data/priv_validator_state.json"), false);
  }
}

export async function cleanupHost(op: HostOperation) {
  const plan = await inventory(op);
  if (op.fingerprint !== undefined) {
    if (op.fingerprint !== plan.fingerprint)
      throw Error("Inventory changed. Review again.");
    for (const node of plan.nodes) await remove(node, op.scope === "reset");
  }
  return plan;
}
