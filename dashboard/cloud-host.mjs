import { portsForServices } from "./node-services.mjs";
import { remoteSample } from "./node-resources.mjs";
import { managePrivateSSH, proxyOptions } from "./private-ssh.mjs";
import {
  hybridIdentity,
  generatedPublicKey,
} from "./cloud-keys.mjs";
import { lookup, withAccess, privateRoute } from "./cloud-accounts.mjs";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, createReadStream, statSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { verifyManifest } from "@grph-net/node-manager";

const text = (file) => readFileSync(file, "utf8");
const source = (name) => text(new URL(name, import.meta.url));
// The command is fixed. Host data, certificates and the signed archive use stdin.
const command =
  'export PATH="$HOME/.grph-tools/node-24.24.0/bin:$PATH"; ' +
  "node --input-type=module -e '" +
  source("./cloud-worker.mjs")
    .replace(
      "./removal-guard.mjs",
      "data:text/javascript;base64," +
        Buffer.from(
          source("./removal-guard.mjs").replace(
            "./signing-files.mjs",
            "data:text/javascript;base64," +
              Buffer.from(source("./signing-files.mjs")).toString("base64"),
          ),
        ).toString("base64"),
    )
    .replace(
      "./local-reset.js",
      "data:text/javascript;base64," +
        Buffer.from(
          text(
            new URL(
              "local-reset.js",
              import.meta.resolve("@grph-net/node-manager"),
            ),
          ),
        ).toString("base64"),
    )
    .replace(
      "./node-resources.mjs",
      "data:text/javascript;base64," +
        Buffer.from(source("./node-resources.mjs")).toString("base64"),
    )
    .replaceAll("'", "'\\''") +
  "'";
export function sshTarget(input) {
  const { host, user, port = 22, identityFile, knownHosts } = input ?? {};
  if (
    typeof host !== "string" ||
    (!isIP(host) &&
      (host.length > 253 ||
        !host
          .split(".")
          .every((x) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(x))))
  )
    throw Error("Enter a server hostname or IP address.");
  if (
    typeof user !== "string" ||
    !/^[a-z_][a-z0-9_-]{0,63}$/i.test(user) ||
    user === "root"
  )
    throw Error("Enter a dedicated non-root SSH username.");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Enter an SSH port between 1 and 65535.");
  for (const file of [identityFile, knownHosts])
    if (
      file !== undefined &&
      (typeof file !== "string" ||
        !isAbsolute(file) ||
        !/^[a-z0-9_./:-]+$/i.test(file))
    )
      throw Error(
        "SSH files need absolute paths without spaces or expansion characters.",
      );
  return { host, user, port, identityFile, knownHosts };
}
const setupScript = source("./cloud-prepare.sh").replaceAll("'", "'\\''");
function tunnel(ports, services) {
  return portsForServices(ports, services).flatMap((p) => [
    "-L",
    "127.0.0.1:" + p + ":127.0.0.1:" + p,
  ]);
}
const runtimeFiles = () =>
  Object.fromEntries(
    [
      "network-profile.mjs",
      "profile-nodes.mjs",
      "node-services.mjs",
      "node-logs.mjs",
    ].map((name) => [name, source("./" + name)]),
  );

export function cloudHost(registry, network, { ssh, runtimeDirectory, downloadArtifact }) {
  const { sshProgram, hybridArgs } = ssh;
  function connect(target, forward, remoteCommand = command, bootstrap = false) {
    return spawn(sshProgram, sshArgs(target, forward, remoteCommand, bootstrap), {
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
  function sshArgs(target, forward, remoteCommand, bootstrap = false) {
    const { host, user, port, identityFile, knownHosts } = sshTarget(target);
    return [
      "-T",
      "-F",
      "none",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "BatchMode=yes",
      "-o",
      "ForwardAgent=no",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ConnectTimeout=12",
      "-o",
      "ServerAliveInterval=10",
      "-o",
      "ServerAliveCountMax=3",
      ...(identityFile ? ["-o", "IdentitiesOnly=yes", "-i", identityFile] : []),
      ...proxyOptions(target, sshArgs, sshProgram),
      ...(knownHosts && !target[privateRoute]
        ? [
            "-o",
            "GlobalKnownHostsFile=none",
            "-o",
            "UserKnownHostsFile=" + knownHosts,
          ]
        : []),
      ...hybridArgs(target[hybridIdentity], bootstrap),
      ...forward,
      "-p",
      String(port),
      "-l",
      user,
      host,
      remoteCommand,
    ];
  }
  function setup(target, action, input = "") {
    const child = connect(
      target,
      [],
      "sh -c '" + setupScript + "' grph " + action,
      action === "authorize",
    );
    return new Promise((resolve, reject) => {
      let out = "",
        err = "";
      const timer = setTimeout(
        () => child.kill(),
        action === "prepare" ? 600000 : 30000,
      );
      child.stdout.on("data", (b) => {
        if (out.length < 256) out += b;
      });
      child.stderr.on("data", (b) => {
        if (err.length < 4096) err += b;
      });
      child.stdin.on("error", () => {});
      child.on("error", () => reject(Error("OpenSSH could not start.")));
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(out.trim());
        const reason = {
          31: "Use a non-root account on Linux x64 or arm64 with glibc 2.38 or later.",
          32: "Check permissions on the SSH directory and authorized_keys.",
          37: "The server does not recognize this SSH key type. Check its OpenSSH version and allowed public key algorithms. No key was added.",
          33: "Automatic package installation requires Debian or Ubuntu with sudo. Install the required tools manually and check again.",
          34: "The required software changed. Check the connection again.",
          35: "Package installation failed. Check apt repository access and non-interactive sudo permissions or ask the server administrator to install the listed packages.",
          36: "Could not install the verified Node.js runtime. Check nodejs.org access, disk space and the private runtime directory.",
        }[code];
        if (reason) return reject(Error(reason));
        if (/host key|identification has changed/i.test(err))
          return reject(
            Error(
              "SSH host key is untrusted or changed. Verify it independently and update known_hosts.",
            ),
          );
        if (target[hybridIdentity] && /no matching key exchange/i.test(err))
          return reject(
            Object.assign(
              Error(
                "The server and controller have no common post-quantum SSH key exchange.",
              ),
              { sshIssue: "exchange" },
            ),
          );
        if (/permission denied/i.test(err))
          return reject(
            Object.assign(
              Error(
                target[hybridIdentity]
                  ? "SSH authentication failed. Verify the Vault key and confirm the server allows " +
                      target[hybridIdentity] +
                      "."
                  : "SSH authentication failed. Check the user and SSH key.",
              ),
              { sshIssue: "login" },
            ),
          );
        reject(
          Error(
            "SSH setup failed. Check the server address, access and network connection.",
          ),
        );
      });
      child.stdin.end(input + "\n");
    });
  }
  async function inspect(target) {
    const report = await setup(target, "inspect");
    if (!report) return null;
    const missing = report.split(" ");
    if (
      !missing.every((name) =>
        [
          "bash",
          "openssl",
          "jq",
          "tar",
          "curl",
          "gzip",
          "ca-certificates",
          "Node.js-24.24.0",
        ].includes(name),
      )
    )
      throw Error("Unexpected SSH response. Check the server login shell.");
    return { missing };
  }
  async function exchange(target, request, archive, forward = [], onPart) {
    const child = connect(target, forward);
    const keep = request.action === "run";
    let output = "",
      errors = "";
    child.stderr.on("data", (b) => {
      if (errors.length < 4096) errors += b;
    });
    child.stdin.on("error", () => {});
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          child.kill();
          reject(Error("SSH operation timed out. Check the VM and connection."));
        },
        archive || ["inspectRemoval", "erase"].includes(request.action)
          ? 600000
          : 30000,
      );
      const finish = (e, r) => {
        clearTimeout(timer);
        if (e) reject(e);
        else resolve(r);
      };
      child.once("error", () =>
        finish(Error("Could not run OpenSSH on this computer.")),
      );
      child.once("close", () =>
        finish(
          Error(
            /host key|identification has changed/i.test(errors)
              ? "SSH host key is untrusted or changed. Verify it independently and update known_hosts."
              : /permission denied/i.test(errors)
                ? "SSH authentication failed. Check the user and SSH key."
                : /forwarding failed|cannot listen/i.test(errors)
                  ? "SSH forwarding failed. Check forwarding permissions and local ports."
                  : "SSH session closed. Check the host, Node.js 22+ and SSH access.",
          ),
        ),
      );
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (b) => {
        output += b;
        if (output.length > 5 * 1024 * 1024) {
          child.kill();
          finish(Error("Unexpected cloud response."));
          return;
        }
        if (!output.includes("\n")) return;
        try {
          const lines = output.split("\n");
          output = lines.pop();
          for (const line of lines) {
            const reply = JSON.parse(line);
            if (reply.part && onPart) {
              onPart(reply.part);
              continue;
            }
            if (keep && reply.metrics) {
              child.resources = remoteSample(reply.metrics);
              child.sampleTime = Date.now();
              continue;
            }
            if (reply.error) throw Error(reply.error);
            finish(null, keep ? child : reply.result);
          }
        } catch (e) {
          child.kill();
          finish(
            Error(
              "Cloud operation failed. " +
                (e.message.startsWith("GRPH ")
                  ? e.message
                  : "Check the host setup."),
            ),
          );
        }
      });
    });
    const header = Buffer.from(JSON.stringify({ ...request, participantJoins: !!downloadArtifact }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    child.stdin.write(length);
    child.stdin.write(header);
    if (archive) {
      const input = createReadStream(archive);
      input.on("error", () => child.kill());
      child.once("close", () => input.destroy());
      input.pipe(child.stdin);
    } else if (!keep) child.stdin.end();
    return result;
  }
  async function check(target) {
    const info = await exchange(target, { action: "check" });
    if (!["linux-arm64", "linux-amd64"].includes(info?.platform))
      throw Error("Use a supported Linux server.");
    return info;
  }
  async function install(input, body) {
    const target = sshTarget(input);
    const { platform } = await check(input);
    const signed = downloadArtifact && body.data?.source;
    if (!signed && !registry)
      throw Error("Open the signed local release registry first.");
    const pem = signed?.publicKey ?? text(join(registry, "local.pub")),
      manifest = signed
        ? JSON.stringify(signed.envelope)
        : text(join(registry, "public/local/active.json"));
    const release = verifyManifest(
      JSON.parse(manifest),
      pem,
      signed ? network : "local",
    );
    if (
      signed &&
      (release.genesis.sha256 !== body.data.digest ||
        JSON.stringify(release.peers) !== JSON.stringify(body.data.bootstrap))
    )
      throw Error("The release differs from the joined network.");
    if (body.data && body.data.version !== release.version)
      throw Error(
        "Select the signed release matching this network before joining a cloud node.",
      );
    const sha = release.artifacts[platform]?.sha256;
    if (!/^[a-f0-9]{64}$/.test(sha))
      throw Error("Missing signed Linux build for this VM.");
    const temp = signed && mkdtempSync(join(tmpdir(), "grph-release-"));
    try {
      const archive = join(
        temp || join(registry, "public/local"),
        sha + ".tar.gz",
      );
      if (signed)
        await downloadArtifact(signed, release.artifacts[platform], archive);
      if (
        createHash("sha256").update(readFileSync(archive)).digest("hex") !== sha
      )
        throw Error("Linux release checksum mismatch.");
      const workspace = randomUUID();
      const files = {
        ...runtimeFiles(),
        ...(body.action === "assemble"
          ? { "assemble-network.mjs": source("./assemble-network.mjs") }
          : {}),
        "manifest.mjs": text(
          new URL("manifest.js", import.meta.resolve("@grph-net/node-manager")),
        ),
      };
      const result = await exchange(
        input,
        {
          ...body,
          network,
          platform,
          workspace,
          manifest,
          pem,
          sha,
          files,
          bytes: statSync(archive).size,
        },
        archive,
      );
      return { ...result, remote: { ...target, platform, workspace } };
    } finally {
      if (temp) rmSync(temp, { recursive: true, force: true });
    }
  }
  async function run(remote, v, data, ca, cert, member = false) {
    const forward = tunnel(v.ports, v.services);
    const bridges = [];
    if (member)
      for (const peer of data.validators) {
        const path = "/tmp/grph-" + randomUUID() + ".sock";
        forward.push("-R", path + ":127.0.0.1:" + peer.ports.p2p);
        bridges.push({ id: peer.id, path });
      }
    const child = await exchange(
      remote,
      {
        action: "run",
        services: v.services,
        files: runtimeFiles(),
        workspace: remote.workspace,
        network,
        member,
        name: v.name,
        digest: data.digest,
        cert,
        ca: ca.cert,
        bridges,
      },
      null,
      forward,
    );
    child.remoteSession = true;
    return child;
  }
  const readiness = async (access) => ({
    ...((await inspect(access)) ?? (await check(access))),
    ...(access[privateRoute] ? { privateSSH: true } : {}),
  });
  // Reuse a single failed hybrid check during review instead of repeatedly
  // presenting a rejected key to a login service with rate limits.
  let lastCheck;
  function checkId(target, fingerprint) {
    return JSON.stringify([
      target.connection,
      target.server,
      target.host,
      target.user,
      target.port,
      fingerprint,
    ]);
  }
  return {
    manageSSH: (target, vault, options, save) =>
      managePrivateSSH(target, vault, options, {
        connect,
        runtimeDirectory,
        inspect: readiness,
        failure:
          lastCheck?.id === checkId(target, options.fingerprint) &&
          Date.now() < lastCheck.until
            ? lastCheck.failure
            : undefined,
        save,
      }),
    check: (target, vault) =>
      withAccess(target, vault, true, async (access) => {
        lastCheck = undefined;
        try {
          return await readiness(access);
        } catch (error) {
          if (access[privateRoute])
            throw Error(
              "Private OpenSSH check failed. Verify the original login, saved host keys and installed files. " +
                error.message,
            );
          if (access[hybridIdentity] && error.sshIssue) {
            lastCheck = {
              id: checkId(target, lookup(vault, target.connection).fingerprint),
              failure: error.sshIssue,
              until: Date.now() + 10 * 60 * 1000,
            };
          }
          throw error;
        }
      }),
    async setup(
      target,
      vault,
      { action, approved, missing, bootstrapFile, fingerprint },
    ) {
      if (approved !== true)
        throw Error("Review and approve this server change first.");
      return withAccess(target, vault, true, async (access) => {
        if (action === "authorizeKey") {
          const c = lookup(vault, target.connection);
          if (
            !c.generated ||
            c.fingerprint !== fingerprint ||
            !generatedPublicKey(c.publicKey)
          )
            throw Error("Reload your generated SSH key from Vault.");
          await setup(
            { ...access, identityFile: bootstrapFile },
            "authorize",
            c.publicKey,
          );
        } else {
          const plan = await inspect(access);
          if (!plan || JSON.stringify(missing) !== JSON.stringify(plan.missing))
            throw Error(
              "Check the server again to review the current software requirements.",
            );
          await setup(access, "prepare", plan.missing.join(" "));
        }
        return readiness(access);
      });
    },
    install: (target, vault, body) =>
      withAccess(target, vault, true, async (access) => {
        const result = await install(access, body);
        if (target.connection) {
          const { host, user, port, platform, workspace } = result.remote;
          result.remote = {
            host,
            user,
            port,
            platform,
            workspace,
            connection: target.connection,
            server: target.server,
          };
        }
        return result;
      }),
    logs: (remote, vault, request) =>
      withAccess(remote, vault, false, (access) =>
        exchange(access, {
          ...request,
          action: "nodeLogs",
          workspace: remote.workspace,
          files: runtimeFiles(),
          network,
        }),
      ),
    installSigner: (remote, vault, request) =>
      withAccess(remote, vault, false, (access) =>
        exchange(access, {
          ...request,
          action: "installSigner",
          workspace: remote.workspace,
          network,
        }),
      ),
    removal: (remote, vault, request, onPart) =>
      withAccess(remote, vault, false, (access) =>
        exchange(
          access,
          {
            ...request,
            action: request.fingerprint ? "erase" : "inspectRemoval",
            workspace: remote.workspace,
            network,
          },
          null,
          [],
          onPart,
        ),
      ),
    run: (remote, vault, ...args) =>
      withAccess(remote, vault, false, (access) =>
        run({ ...access, workspace: remote.workspace }, ...args),
      ),
  };
}
