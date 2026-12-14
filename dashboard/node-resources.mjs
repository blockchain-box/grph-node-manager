import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, statfs, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
const run = promisify(execFile);
const output = async (command, args) =>
  (
    await run(command, args, {
      timeout: 1800,
      maxBuffer: 16384,
      env: { PATH: process.env.PATH, LC_ALL: "C" },
    })
  ).stdout.trim();
const cache = new Map();
function cached(key, ms, read) {
  const previous = cache.get(key);
  if (previous?.until > Date.now()) return previous.value;
  if (cache.size >= 128) cache.delete(cache.keys().next().value);
  const value = read().catch(() => ({}));
  cache.set(key, { until: Date.now() + ms, value });
  return value;
}
// Attribute only sockets belonging to the daemon, never other processes on the VM.
async function listeners(pid) {
  const ports = [];
  let loopback = true;
  if (process.platform === "linux") {
    const root = "/proc/" + pid;
    const sockets = new Set(
      await Promise.all(
        (await readdir(root + "/fd")).map((fd) =>
          readlink(root + "/fd/" + fd).catch(() => ""),
        ),
      ),
    );
    for (const table of ["tcp", "tcp6"]) {
      const lines = await readFile(root + "/net/" + table, "utf8").catch(
        (e) => {
          if (e.code === "ENOENT" && table === "tcp6") return "";
          throw e;
        },
      );
      for (const row of lines.split("\n")) {
        const f = row.trim().split(/\s+/);
        if (f[3] !== "0A" || !sockets.has("socket:[" + f[9] + "]")) continue;
        const [ip, port] = f[1].split(":");
        if (!["0100007F", "00000000000000000000000001000000"].includes(ip))
          loopback = false;
        ports.push(parseInt(port, 16));
      }
    }
  } else {
    const data = await output("lsof", [
      "-anP",
      "-p",
      String(pid),
      "-iTCP",
      "-sTCP:LISTEN",
      "-Fn",
    ]);
    for (const line of data.split("\n").filter((l) => l.startsWith("n"))) {
      if (!/^n(127\.0\.0\.1|\[::1\]):/.test(line)) loopback = false;
      ports.push(Number(line.split(":").at(-1)));
    }
  }
  return ports.length ? { ports, loopback } : {};
}
async function memory(home, pid) {
  // An earlier console may still own this process. Identify it by its open node log.
  const external = !pid;
  if (!pid)
    pid = Number(await output("lsof", ["-t", join(home, "launch.log")]));
  if (!Number.isSafeInteger(pid) || pid <= 0) return {};
  if (process.platform === "linux") {
    const status = await readFile("/proc/" + pid + "/status", "utf8");
    if (!/^Name:\s+grphd$/m.test(status)) return {};
    const match = status.match(/^VmRSS:\s+(\d+) kB/m);
    return {
      ...(match ? { rss: Number(match[1]) * 1024 } : {}),
      ...(await listeners(pid).catch(() => ({}))),
    };
  }
  const line = await output("ps", [
    "-p",
    String(pid),
    "-o",
    "rss=,%cpu=,etime=,comm=",
  ]);
  const m = line.match(/^(\d+)\s+([\d.]+)\s+([\d:-]+)\s+(?:.*\/)?grphd$/);
  if (!m) return {};
  let consolePort;
  if (external)
    try {
      const parent = await output("ps", ["-p", String(pid), "-o", "ppid="]);
      if (
        /^\d+$/.test(parent) &&
        (await output("ps", ["-p", parent, "-o", "command="])).includes(
          "/grph-deployment/scripts/phase3.mjs ",
        )
      ) {
        const listens = await output("lsof", [
          "-anP",
          "-p",
          parent,
          "-iTCP",
          "-sTCP:LISTEN",
          "-Fn",
        ]);
        consolePort =
          Number(listens.match(/^n127\.0\.0\.1:(\d+)$/m)?.[1]) || undefined;
      }
    } catch {}
  return {
    ...(await listeners(pid).catch(() => ({}))),
    consolePort,
    rss: Number(m[1]) * 1024,
    cpu: Number(m[2]),
    elapsed: m[3],
  };
}
export async function sample(home, pid, running = true) {
  const [disk, index, space, processInfo] = await Promise.all([
    cached("disk:" + home, 60000, async () => ({
      disk: parseInt(await output("du", ["-sk", home]), 10) * 1024,
    })),
    cached("index:" + home + ":" + pid, 60000, async () => ({
      indexDisk:
        parseInt(
          await output("du", ["-sk", join(home, "data/tx_index.db")]),
          10,
        ) * 1024,
    })),
    statfs(home)
      .then((s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }))
      .catch(() => ({})),
    running
      ? cached("pid:" + home + ":" + pid, 4500, () => memory(home, pid))
      : {},
  ]);
  return { ...disk, ...index, ...space, ...processInfo };
}
export function resources(home, remote, child, running) {
  if (!remote) return sample(home, child?.pid, running);
  if (child?.sampleTime > Date.now() - 30000) return child.resources;
}
// Only accept numeric measurements from the VM.
export function remoteSample(data) {
  const result = Object.fromEntries(
    ["rss", "disk", "free", "total", "indexDisk"]
      .filter((k) => Number.isSafeInteger(data?.[k]) && data[k] >= 0)
      .map((k) => [k, data[k]]),
  );

  if (
    Array.isArray(data?.ports) &&
    data.ports.length > 0 &&
    data.ports.length < 128 &&
    data.ports.every((p) => Number.isInteger(p) && p > 0 && p <= 65535) &&
    typeof data.loopback === "boolean"
  ) {
    result.ports = data.ports;
    result.loopback = data.loopback;
  }
  return result;
}
