import {
  hybridType,
  hybridIdentity,
} from "./cloud-keys.mjs";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isIP } from "node:net";
import { randomUUID, createHash, createPrivateKey } from "node:crypto";

const run = promisify(execFile);
const field = (s, max = 8192) => {
  if (typeof s !== "string" || !s.trim() || s.length > max || s.includes("\0"))
    throw Error("Check the required cloud account fields.");
  return s.trim();
};
const temp = () => mkdtempSync(join(tmpdir(), "grph-access-"));
function put(dir, name, text) {
  const path = join(dir, name);
  writeFileSync(path, text, { flag: "wx", mode: 0o600 });
  return path;
}
function serviceAccount(json) {
  try {
    const {
      type,
      project_id,
      client_email,
      private_key,
      private_key_id,
      client_id,
    } = JSON.parse(json);
    if (
      type !== "service_account" ||
      !client_email?.endsWith(".gserviceaccount.com") ||
      createPrivateKey(private_key).asymmetricKeyType !== "rsa"
    )
      throw Error();
    return {
      type,
      project_id,
      client_email,
      private_key,
      private_key_id,
      client_id,
      token_uri: "https://oauth2.googleapis.com/token",
      universe_domain: "googleapis.com",
    };
  } catch {
    throw Error("Choose a valid Google service account JSON key.");
  }
}
export function connection(input, old, { generation, keygenProgram }) {
  const { provider } = input;
  if (old && provider !== old.provider)
    throw Error("Use a new connection to change providers.");
  const c = {
    id: old?.id ?? randomUUID(),
    name: field(input.name, 60),
    provider,
    user: field(input.user, 64),
    port: input.port,
  };
  if (
    !/^[a-z_][a-z0-9_-]*$/i.test(c.user) ||
    c.user === "root" ||
    !Number.isInteger(c.port) ||
    c.port < 1 ||
    c.port > 65535
  )
    throw Error("Check the non-root SSH username and port.");
  if (provider === "hetzner") c.token = field(input.token || old?.token);
  else if (provider === "aws") {
    c.region = field(input.region, 50);
    if (!/^[a-z]{2}(-[a-z]+)+-\d+$/.test(c.region))
      throw Error("Enter an AWS region such as eu-central-1.");
    const renew = !old || input.access || input.secret || input.session;
    c.access = field(renew ? input.access : old.access);
    c.secret = field(renew ? input.secret : old.secret);
    c.session = renew
      ? input.session
        ? field(input.session, 16384)
        : ""
      : old.session;
  } else if (provider === "gcp") {
    c.project = field(input.project, 63);
    if (!/^[a-z][a-z0-9-]+[a-z0-9]$/.test(c.project))
      throw Error("Enter a Google Cloud project ID.");
    c.service = input.service
      ? serviceAccount(field(input.service, 32768))
      : old?.service;
    if (!c.service) throw Error("Select the service account JSON file.");
  } else throw Error("Unsupported provider.");
  if (input.generateKey === true && (old || input.key))
    throw Error(
      "Generate a key only for a new connection without an imported key.",
    );
  const option =
    input.generateKey === true ? generation(input.keyType) : undefined;
  if (!option) c.key = field(input.key || old?.key, 32768) + "\n";
  c.generated = !!option || (!input.key && !!old?.generated);
  c.keyType =
    option?.id ?? (c.generated ? (old?.keyType ?? "ed25519") : undefined);
  if (old?.routes && !input.key) c.routes = old.routes;
  c.pins = input.pins ? field(input.pins, 65536) + "\n" : old?.pins;
  const dir = temp();
  try {
    if (input.generateKey === true) {
      const path = join(dir, "generated");
      execFileSync(
        keygenProgram,
        [
          "-q",
          "-t",
          option.type,
          ...(option.bits ? ["-b", option.bits] : []),
          "-C",
          "grph-cloud",
          "-N",
          "",
          "-f",
          path,
        ],
        { stdio: "ignore", timeout: 30000 },
      );
      c.key = readFileSync(path, "utf8");
    }
    const pub = execFileSync(
      keygenProgram,
      ["-y", "-P", "", "-f", put(dir, "identity", c.key)],
      { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 5000 },
    );
    c.publicKey = pub.trim().split(/\s+/).slice(0, 2).join(" ");
    if (option && !option.wire.includes(c.publicKey.split(" ")[0]))
      throw Error();
    c.fingerprint =
      "SHA256:" +
      createHash("sha256")
        .update(Buffer.from(pub.split(" ")[1], "base64"))
        .digest("base64")
        .replace(/=+$/, "");
  } catch {
    if (option)
      throw Error(
        "Could not generate " +
          option.label +
          ". Check that ssh and ssh-keygen both support this key type.",
      );
    throw Error(
      "Choose a dedicated SSH private key without a file passphrase. The vault encrypts it when saved.",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return c;
}
export function summaries(data) {
  return (data.cloud ?? []).map(
    ({
      id,
      name,
      provider,
      user,
      port,
      region,
      project,
      keyType,
      publicKey,
      generated,
      fingerprint,
      pins,
    }) => ({
      id,
      name,
      provider,
      user,
      port,
      region,
      project,
      keyType,
      publicKey,
      generated,
      fingerprint,
      pinned: !!pins,
    }),
  );
}
export function lookup(data, id) {
  const c = data.cloud?.find((x) => x.id === id);
  if (!c)
    throw Error("Unlock the vault and choose an existing cloud connection.");
  return c;
}
export async function servers(c, { execute = run, http = fetch } = {}) {
  const rows = [];
  function add(id, name, zone, running, ...addresses) {
    const ips = [...new Set(addresses.filter((ip) => isIP(ip)))];
    if (running && id && ips.length)
      rows.push({ id: String(id), name: String(name || id), zone, ips });
  }
  const dir = temp();
  try {
    const env = { PATH: process.env.PATH, HOME: dir, LANG: "C.UTF-8" };
    const opts = { env, timeout: 45000, maxBuffer: 16 * 1024 * 1024 };
    if (c.provider === "hetzner") {
      for (let page = 1; page <= 100; page++) {
        const r = await http(
          "https://api.hetzner.cloud/v1/servers?per_page=50&page=" + page,
          {
            headers: { Authorization: "Bearer " + c.token },
            redirect: "error",
            signal: AbortSignal.timeout(15000),
          },
        );
        if (!r.ok) throw Error();
        const body = await r.json();
        for (const s of body.servers)
          add(
            s.id,
            s.name,
            s.datacenter?.location?.name,
            s.status === "running",
            s.public_net?.ipv4?.ip,
            ...(s.private_net ?? []).map((n) => n.ip),
          );
        if (!body.meta?.pagination?.next_page) break;
      }
    } else if (c.provider === "aws") {
      Object.assign(env, {
        AWS_ACCESS_KEY_ID: c.access,
        AWS_SECRET_ACCESS_KEY: c.secret,
        AWS_EC2_METADATA_DISABLED: "true",
        AWS_PAGER: "",
        AWS_CONFIG_FILE: "/dev/null",
        AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
      });
      if (c.session) env.AWS_SESSION_TOKEN = c.session;
      const { stdout } = await execute(
        "aws",
        [
          "ec2",
          "describe-instances",
          "--region",
          c.region,
          "--filters",
          "Name=instance-state-name,Values=running",
          "--output",
          "json",
        ],
        opts,
      );
      for (const r of JSON.parse(stdout).Reservations)
        for (const s of r.Instances)
          add(
            s.InstanceId,
            s.Tags?.find((t) => t.Key === "Name")?.Value,
            s.Placement?.AvailabilityZone,
            s.State?.Name === "running",
            s.PublicIpAddress,
            s.PrivateIpAddress,
          );
    } else if (c.provider === "gcp") {
      Object.assign(env, {
        CLOUDSDK_CONFIG: dir,
        CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE: put(
          dir,
          "account.json",
          JSON.stringify(c.service),
        ),
        CLOUDSDK_CORE_DISABLE_PROMPTS: "1",
        CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: "true",
      });
      const { stdout } = await execute(
        "gcloud",
        [
          "compute",
          "instances",
          "list",
          "--project",
          c.project,
          "--format=json",
          "--filter=status=RUNNING",
        ],
        opts,
      );
      for (const s of JSON.parse(stdout))
        add(
          s.id,
          s.name,
          s.zone?.split("/").pop(),
          s.status === "RUNNING",
          ...(s.networkInterfaces ?? []).flatMap((n) => [
            ...(n.accessConfigs ?? []).map((a) => a.natIP),
            n.networkIP,
          ]),
        );
    } else throw Error();
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    if (e.code === "ENOENT" && c.provider !== "hetzner")
      throw Error(
        "Install " +
          (c.provider === "aws" ? "AWS CLI" : "Google Cloud CLI (gcloud)") +
          " on the controller and reopen the dashboard.",
      );
    throw Error(
      "Could not list servers. Check the connection, credentials, location and permission to list instances.",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export const privateRoute = Symbol("verified private SSH route");
export async function withAccess(target, vault, refresh, operation) {
  if (!target?.connection) return operation(target);
  const c = lookup(vault, target.connection);
  if (refresh) {
    const match = (await servers(c)).find(
      (s) => s.id === target.server && s.ips.includes(target.host),
    );
    if (!match || target.user !== c.user || target.port !== c.port)
      throw Error(
        "Server details changed. Refresh the server list and select again.",
      );
  }
  const dir = temp();
  try {
    return await operation({
      host: target.host,
      user: target.user,
      port: target.port,
      [privateRoute]: c.routes?.find(
        (r) =>
          r.fingerprint === c.fingerprint &&
          r.server === target.server &&
          r.host === target.host &&
          r.user === target.user &&
          r.port === target.port,
      ),
      [hybridIdentity]: hybridType(c.publicKey),
      identityFile: put(dir, "identity", c.key),
      knownHosts: c.pins ? put(dir, "known_hosts", c.pins) : undefined,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
