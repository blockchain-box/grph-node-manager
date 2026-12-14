import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  generatedPublicKey,
  hybridIdentity,
} from "./cloud-keys.mjs";
import { lookup, withAccess, privateRoute } from "./cloud-accounts.mjs";

const installer = readFileSync(
  new URL("./install-private-ssh.sh", import.meta.url),
  "utf8",
);
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
const validId = (id) => /^[0-9a-f-]{36}$/.test(id);
const validPin = (key) => /^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(key);
const direct = (access, identityFile) => ({
  host: access.host,
  user: access.user,
  port: access.port,
  knownHosts: access.knownHosts,
  identityFile,
});

// The original login transports stdio only. The inner session verifies its own
// host key and requires hybrid authentication and hybrid key exchange.
export function proxyOptions(access, args, sshProgram = "ssh") {
  const route = access[privateRoute];
  if (!route) return [];
  if (!access[hybridIdentity] || !validId(route.id) || !validPin(route.pin))
    throw Error(
      "Invalid private OpenSSH installation. Check your Vault backup.",
    );
  const folder = dirname(access.identityFile);
  const alias = "grph-" + route.id;
  const proxy = join(folder, randomUUID() + ".sh");
  const hosts = proxy + ".hosts";
  const remote =
    'd="$HOME/.grph-tools/ssh-' +
    route.id +
    '"; exec "$d/sshd" -i -f "$d/config"';
  const command = [
    sshProgram,
    ...args(direct(access, route.bootstrapFile), [], remote),
  ];
  writeFileSync(proxy, "exec " + command.map(quote).join(" ") + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  writeFileSync(hosts, alias + " " + route.pin + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  return [
    "-o",
    "ProxyCommand=/bin/sh " + proxy,
    "-o",
    "HostKeyAlias=" + alias,
    "-o",
    "UserKnownHostsFile=" + hosts,
    "-o",
    "GlobalKnownHostsFile=none",
  ];
}

const probe = `set -eu
[ "$(id -u)" != 0 ] && [ "$(uname -s)" = Linux ] || exit 41
case "$(uname -m)" in x86_64) arch=amd64 ;; arm64|aarch64) arch=arm64 ;; *) exit 41 ;; esac
IFS= read -r key
support=no
if printf '%s\\n' "$key" | ssh-keygen -lf - >/dev/null 2>&1; then support=yes; fi
printf '%s %s\\n' "$arch" "$support"`;

async function execute(connect, target, command, input = "") {
  const child = connect(target, [], command);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => child.kill(), 60000);
    let out = "",
      error = "";
    child.stdout.on("data", (b) => {
      if (out.length < 256) out += b;
    });
    child.stderr.on("data", (b) => {
      if (error.length < 4096) error += b;
    });
    child.stdin.on("error", () => {});
    child.on("error", () =>
      reject(Error("Cannot run the original SSH client.")),
    );
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out.trim());
      reject(
        Error(
          /host key|identification has changed/i.test(error)
            ? "Verify the original SSH host key before continuing."
            : code === 255
              ? "Could not verify the existing SSH login. Check the original identity file or agent and retry."
              : "Private OpenSSH setup failed. Check Linux architecture, disk space, libcrypto.so.3, zlib, tar and executable home directory permissions.",
        ),
      );
    });
    child.stdin.end(input);
  });
}

export async function managePrivateSSH(target, vault, options, tools) {
  const { action, approved, bootstrapFile, fingerprint, plan } = options;
  const { connect, inspect, save } = tools;
  if (!approved || !target?.connection)
    throw Error(
      "Approve use of an existing login for a Vault connection first.",
    );
  const c = lookup(vault, target.connection);
  if (
    c.fingerprint !== fingerprint ||
    !generatedPublicKey(c.publicKey) ||
    !c.publicKey.startsWith("ssh-mldsa44-ed25519 ")
  )
    throw Error(
      "Use a current ML-DSA-44 + Ed25519 key from Vault and refresh the connection.",
    );
  return withAccess(target, vault, true, async (access) => {
    if (access[privateRoute])
      throw Error(
        "This server already has a verified private OpenSSH installation. Check the original login and saved key.",
      );
    if (!tools.failure)
      throw Error(
        "Check the selected server again before reviewing OpenSSH support.",
      );
    const exchangeFailed = tools.failure === "exchange";
    const original = direct(access, bootstrapFile);
    const checkOriginal = () =>
      execute(connect, original, "sh -c " + quote(probe), c.publicKey + "\n");
    const report = await checkOriginal();
    if (!/^(amd64|arm64) (yes|no)$/.test(report))
      throw Error("Unexpected SSH response. Check the login shell.");
    const [arch, support] = report.split(" ");
    const reason = exchangeFailed
      ? "exchange"
      : support === "no"
        ? "key"
        : "authorization";
    const review = createHash("sha256")
      .update(
        JSON.stringify([
          target.connection,
          target.server,
          target.host,
          target.port,
          target.user,
          bootstrapFile,
          fingerprint,
          arch,
          reason,
        ]),
      )
      .digest("hex");
    if (action === "probeSSH")
      return { sshReview: { arch, reason, plan: review } };
    if (
      action !== "installSSH" ||
      review !== plan ||
      reason === "authorization"
    )
      throw Error("Check OpenSSH support again before installing.");
    let archive;
    try {
      archive = readFileSync(
        join(tools.runtimeDirectory, "openssh-server", "10.6p2-linux-" + arch, "openssh.tar.gz"),
      );
    } catch {
      throw Error(
        "The controller needs the Linux " +
          arch +
          " OpenSSH bundle. See the deployment README for build instructions.",
      );
    }
    const id = randomUUID();
    const digest = createHash("sha256").update(archive).digest("hex");
    const command =
      "sh -c " +
      quote(installer) +
      " grph " +
      id +
      " " +
      digest +
      " " +
      quote(c.publicKey);
    const pin = await execute(connect, original, command, archive);
    try {
      if (!validPin(pin))
        throw Error("Could not verify the new private server host key.");
      const route = {
        id,
        pin,
        bootstrapFile,
        fingerprint,
        host: target.host,
        user: target.user,
        port: target.port,
        server: target.server,
      };
      const result = await inspect({ ...access, [privateRoute]: route });
      if ((await checkOriginal()) !== report)
        throw Error(
          "The original SSH login changed. Check it before retrying.",
        );
      c.routes = [...(c.routes ?? []), route];
      await save();
      return { ...result, privateSSH: true };
    } catch (e) {
      const removed = await execute(
        connect,
        original,
        'rm -rf "$HOME/.grph-tools/ssh-' + id + '"',
      ).then(
        () => true,
        () => false,
      );
      throw Error(
        e.message +
          (removed
            ? " The new installation was removed."
            : " Check the original login and the unused directory ~/.grph-tools/ssh-" +
              id +
              "."),
      );
    }
  });
}
