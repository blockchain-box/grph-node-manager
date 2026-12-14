import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { cleanupHost, type HostOperation } from "./cleanup-host.js";
import type { NodeRequest } from "./manager.js";

export const cloudProviders = ["aws", "gcp", "azure", "hetzner", "digitalocean"] as const;
type Provider = typeof cloudProviders[number];
type Connection = {
  host: string;
  user: string;
  port?: number;
  identityFile?: string;
  knownHosts?: string;
};
type RemoteTarget = Connection & (
  | { type: "ssh" }
  | { type: "cloud"; provider: Provider; instanceId?: string }
);
export type DeploymentTarget = { type: "home" | "local" } | RemoteTarget;

function sshArguments(target: RemoteTarget) {
  const { host, user, port = 22, identityFile, knownHosts } = target;
  if (typeof host !== "string" || (!isIP(host) && (host.length > 253 ||
      !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))))
    throw new Error("Enter an SSH hostname or IP address.");
  if (typeof user !== "string" || !/^[a-z_][a-z0-9_-]{0,63}$/i.test(user))
    throw new Error("Invalid SSH user.");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid SSH port.");
  for (const file of [identityFile, knownHosts]) {
    if (file !== undefined && (typeof file !== "string" || !isAbsolute(file) ||
        !/^[a-z0-9_./:\\-]+$/i.test(file)))
      throw new Error("SSH files require absolute paths without spaces or expansion characters.");
  }
  if (target.type === "cloud") {
    if (!cloudProviders.includes(target.provider)) throw new Error("Unsupported cloud provider.");
    if (target.instanceId !== undefined && (typeof target.instanceId !== "string" ||
        !/^[a-z0-9-]{1,128}$/i.test(target.instanceId)))
      throw new Error("Invalid cloud instance ID.");
  }
  return [
    "-T", "-F", "none", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3",
    ...(identityFile ? ["-o", "IdentitiesOnly=yes", "-i", identityFile] : []),
    ...(knownHosts ? ["-o", "GlobalKnownHostsFile=none", "-o", "UserKnownHostsFile=" + knownHosts] : []),
    "-p", String(port), "-l", user, host
  ];
}

// Recheck the VM identity when provisioning supplied one. SSH trust is always mandatory.
export async function verifyInstance(provider: Provider, expected: string, request = fetch) {
  const metadata = async (path: string, headers: Record<string, string> = {}, method = "GET") => {
    const response = await request("http://169.254.169.254" + path, {
      method, headers, signal: AbortSignal.timeout(4000), redirect: "error"
    });
    if (!response.ok) throw new Error("Cannot verify cloud instance metadata.");
    return (await response.text()).trim();
  };
  let id: string;
  switch (provider) {
    case "aws": {
      const token = await metadata("/latest/api/token", { "X-aws-ec2-metadata-token-ttl-seconds": "60" }, "PUT");
      id = await metadata("/latest/meta-data/instance-id", { "X-aws-ec2-metadata-token": token });
      break;
    }
    case "gcp":
      id = await metadata("/computeMetadata/v1/instance/id", { "Metadata-Flavor": "Google" });
      break;
    case "azure":
      id = JSON.parse(await metadata("/metadata/instance/compute?api-version=2021-02-01", { Metadata: "true" })).vmId;
      break;
    case "hetzner":
      id = await metadata("/hetzner/v1/metadata/instance-id");
      break;
    case "digitalocean":
      id = await metadata("/metadata/v1/id");
      break;
    default: throw new Error("Unsupported cloud provider.");
  }
  if (id !== expected) throw new Error("Cloud instance ID does not match the selected host.");
}

// Only this constant crosses the remote shell. Transfer compiled SDK modules and
// request data on stdin. The remote host requires Node, but no npm or checkout.
const bootstrap = `node --input-type=module -e '
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { json } from "node:stream/consumers";
if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Install Node.js 22 or later on the target.");
const { files, request, cleanup, provider, instanceId } = await json(process.stdin);
const dir = await mkdtemp(join(tmpdir(), "grph-manager-"));
try {
  await writeFile(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  for (const [file, contents] of Object.entries(files))
    await writeFile(join(dir, file), contents, { flag: "wx", mode: 0o600 });
  const load = name => import(pathToFileURL(join(dir, name)));
  if (instanceId) await (await load("targets.js")).verifyInstance(provider, instanceId);
  const result = cleanup
    ? {stdout:JSON.stringify(await (await load("cleanup-host.js")).cleanupHost(cleanup)),stderr:""}
    : await (await load("manager.js")).runNode(request);
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
'`;

type Result = { stdout: string; stderr: string };

// Keep dashboard-only settings (especially cloud credentials) on the controller.
function remoteRequest(operation: NodeRequest): NodeRequest {
  const { network, name, action, role, root, sync, manifestUrl, publicKey,
    signerSocket, approveStage, output, recipient, release, releaseSha256 } = operation;
  return { network, name, action, role, root, sync, manifestUrl, publicKey,
    signerSocket, approveStage, output, recipient, release, releaseSha256,
    walletRpc: operation.walletRpc,
    peerTls: operation.peerTls && {
      ca: operation.peerTls.ca, cert: operation.peerTls.cert, key: operation.peerTls.key,
      tunnelTlsName: operation.peerTls.tunnelTlsName
    },
    rpcTls: operation.rpcTls && { cert: operation.rpcTls.cert, key: operation.rpcTls.key },
    transport: operation.transport && {
      endpoint: operation.transport.endpoint, identity: operation.transport.identity,
      policy: operation.transport.policy, homeNodeId: operation.transport.homeNodeId
    } };
}

export async function executeTarget(
  target: DeploymentTarget | undefined,
  request: NodeRequest,
  localExecute: (request: NodeRequest) => Promise<Result>
): Promise<Result> {
  const { target: _target, ...operation } = request;
  if (target === undefined || target?.type === "local" || target?.type === "home")
    return localExecute(operation);
  if (target?.type !== "ssh" && target?.type !== "cloud") throw new Error("Invalid deployment target.");
  return transfer(target, {request:remoteRequest(operation)});
}

export async function inspectOrRemove(target: DeploymentTarget, cleanup: HostOperation) {
  if (target.type === "local" || target.type === "home") return cleanupHost(cleanup);
  if (target.type !== "ssh" && target.type !== "cloud") throw Error("Invalid SSH target");
  const result = await transfer(target,{cleanup});
  return JSON.parse(result.stdout) as Awaited<ReturnType<typeof cleanupHost>>;
}

async function transfer(target:RemoteTarget, message:{request?:NodeRequest; cleanup?:HostOperation}):Promise<Result> {
  const args = sshArguments(target);
  const files: Record<string, string> = {};
  for (const name of message.cleanup ? ["cleanup-host.js", "targets.js"] : ["manager.js", "manifest.js", "targets.js","cleanup-host.js"])
    files[name] = await readFile(new URL(name, import.meta.url), "utf8");

  const payload = JSON.stringify({
    files, ...message,
    ...(target.type === "cloud" && { provider: target.provider, instanceId: target.instanceId }),
  });
  return new Promise((resolve, reject) => {
    const child = execFile("ssh", [...args, bootstrap], {
      timeout: 30 * 60_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8"
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = stderr.trim().slice(-1800) || error.code || "timeout or interruption";
        reject(new Error("SSH deployment failed: " + detail));
        return;
      }
      try {
        const result = JSON.parse(stdout);
        if (typeof result?.stdout === "string" && typeof result?.stderr === "string") {
          resolve({ stdout: result.stdout, stderr: result.stderr });
          return;
        }
      } catch { /* Invalid output is not a successful deployment. */ }
      reject(new Error("Unexpected node manager response from SSH host."));
    });
    child.stdin?.on("error", error => reject(new Error("Could not send deployment request: " + error.message)));
    child.stdin?.end(payload);
  });
}
