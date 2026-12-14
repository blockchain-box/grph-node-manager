import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const day = 86400000;
const current = "launch.log";
const settings = ".logging.json";
const archive = /^launch\.log\.\d{4}-\d\d-\d\d$/;
const date = (time) => new Date(time).toISOString().slice(0, 10);

function policy({ enabled, weeks }) {
  if (typeof enabled !== "boolean" || ![1, 2, 4, 8].includes(weeks))
    throw Error("Choose a logging state and retention of 1, 2, 4 or 8 weeks.");
  return { enabled, weeks };
}

function file(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (
    stat &&
    (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid())
  )
    throw Error("Unsafe node log file.");
  return stat;
}

function readPolicy(home) {
  const path = join(home, settings);
  if (!file(path)) return { enabled: true, weeks: 1 };
  return policy(JSON.parse(readFileSync(path, "utf8")));
}

// Keep today's partial UTC day and the preceding complete days.
function prune(home, weeks, now) {
  const cutoff = date(now - weeks * 7 * day);
  const retained = [];
  for (const name of readdirSync(home)) {
    if (name !== current && !archive.test(name)) continue;
    const path = join(home, name);
    const stat = file(path);
    if (!stat) continue;
    const stamp = name === current ? date(stat.mtimeMs) : name.slice(-10);
    if (stamp < cutoff) unlinkSync(path);
    else retained.push({ path, stamp });
  }
  return retained.sort((a, b) => b.stamp.localeCompare(a.stamp));
}

function tail(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const end = fstatSync(fd).size;
    const bytes = Buffer.alloc(Math.min(end, 65536));
    const count = readSync(fd, bytes, 0, bytes.length, end - bytes.length);
    return bytes.subarray(0, count).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function nodeLogs(home, update, logDate, now = Date.now()) {
  if (!lstatSync(home).isDirectory()) throw Error("Invalid node home.");
  if (update !== undefined) {
    const next = policy(update);
    const tmp = join(home, settings + "." + randomUUID());
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    renameSync(tmp, join(home, settings));
  }
  const config = readPolicy(home);
  const files = prune(home, config.weeks, now);
  const selected = files.find((entry) => entry.stamp === logDate) ?? files[0];
  const path = selected?.path;
  const text = path
    ? tail(path)
        .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
        .replace(
          /(password|passphrase|token|secret|private_key|authorization)["']?\s*[:=]\s*[^\r\n]*/gi,
          "$1=[redacted]",
        )
        .replace(
          /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
          "[redacted]",
        )
    : "";
  return {
    ...config,
    text,
    dates: files.map((entry) => entry.stamp),
    logDate: selected?.stamp,
  };
}

export function captureLogs(child, home) {
  const path = join(home, current);
  let enabled = false,
    today;
  function refresh() {
    try {
      const now = Date.now();
      const config = readPolicy(home);
      enabled = config.enabled;
      if (today === date(now)) return;
      prune(home, config.weeks, now);
      const stat = file(path);
      if (stat && date(stat.mtimeMs) < date(now))
        renameSync(path, path + "." + date(stat.mtimeMs));
      today = date(now);
    } catch {
      enabled = false;
    }
  }
  refresh();
  // A second console or SSH worker can update the policy while this node runs.
  const timer = setInterval(refresh, 1000);
  timer.unref();
  child.once("close", () => clearInterval(timer));
  function capture(bytes) {
    if (!enabled) return;
    try {
      if (today !== date(Date.now())) refresh();
      if (!enabled) return;
      file(path);
      appendFileSync(path, bytes, {
        mode: 0o600,
        flag:
          constants.O_CREAT |
          constants.O_APPEND |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
      });
    } catch {
      // Keep draining both pipes even when disk space is exhausted.
      enabled = false;
    }
  }
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
}
