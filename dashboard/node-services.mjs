import { join } from "node:path";
import { readFileSync, renameSync, writeFileSync, lstatSync } from "node:fs";
import { randomUUID } from "node:crypto";

export function servicesFor(role, input) {
  const rpc = role === "rpc";
  const base = {
    grpc: rpc,
    rest: rpc,
    evm: rpc,
    indexer: rpc || role === "archive",
    gateway: false,
    solana: false,
  };
  if (input === undefined) return base;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.entries(input).some(
      ([k, v]) => !Object.hasOwn(base, k) || typeof v !== "boolean",
    )
  )
    throw Error("Choose only supported node services.");
  const s = { ...base, ...input };
  if (s.rest && !s.grpc) throw Error("Enable Cosmos gRPC for REST.");
  if (s.solana && (!s.evm || !s.rest))
    throw Error("Solana RPC needs EVM RPC, Cosmos REST and gRPC.");
  if (s.gateway && (!s.evm || !s.rest))
    throw Error("The TLS gateway needs EVM and Cosmos REST.");
  return s;
}
export function portsForServices(p, s) {
  return [
    p.p2p,
    p.rpc,
    ...(s.grpc ? [p.grpc] : []),
    ...(s.rest ? [p.rest] : []),
    ...(s.evm ? [p["evm-http"], p["evm-ws"]] : []),
    ...(s.solana ? [p["evm-http"] + 3] : []),
    ...(s.gateway ? [p["evm-http"] + 2] : []),
  ];
}
export function launchArgs(home, options, services) {
  const p = JSON.parse(options.GRPH_NODE_PORTS);
  const s = servicesFor(options.ROLE, services);
  const cfg = join(home, "config/config.toml"),
    app = join(home, "config/app.toml");
  if (!lstatSync(cfg).isFile() || !lstatSync(app).isFile())
    throw Error("Expected regular node configuration files.");
  const original = readFileSync(cfg, "utf8");
  const conf = readFileSync(app, "utf8");
  function setting(text, section, key, value) {
    const start = text.indexOf("[" + section + "]\n");
    const end = text.indexOf("\n[", start + section.length + 3);
    const block = text.slice(start, end < 0 ? undefined : end);
    const pattern = new RegExp("^" + key + "\\s*=.*$", "m");
    if (start < 0 || !pattern.test(block))
      throw Error("Unsupported node setting " + section + "." + key);
    return (
      text.slice(0, start) +
      block.replace(pattern, key + " = " + value) +
      (end < 0 ? "" : text.slice(end))
    );
  }
  function replace(path, prev, next) {
    if (prev === next) return;
    const tmp = path + "." + randomUUID();
    writeFileSync(tmp, next, { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  }
  let config = setting(
    original,
    "tx_index",
    "indexer",
    s.indexer ? '"kv"' : '"null"',
  );
  config = setting(config, "p2p", "laddr", '"tcp://127.0.0.1:' + p.p2p + '"');
  config = setting(config, "p2p", "external_address", '""');
  config = setting(config, "instrumentation", "prometheus", "false");
  replace(
    app,
    conf,
    setting(conf, "api", "address", '"tcp://127.0.0.1:' + p.rest + '"'),
  );
  replace(cfg, original, config);
  // The signed launcher accepts trailing daemon flags after its stage defaults.
  return [
    options.NETWORK,
    "--p2p.laddr=tcp://127.0.0.1:" + p.p2p,
    "--p2p.external-address=",
    "--p2p.pex=false",
    "--rpc.laddr=tcp://127.0.0.1:" + p.rpc,
    "--rpc.grpc_laddr=",
    "--rpc.unsafe=false",
    "--grpc.enable=" + s.grpc,
    "--grpc-web.enable=false",
    "--api.enable=" + s.rest,
    "--json-rpc.enable=" + s.evm,
    "--json-rpc.enable-indexer=false",
    "--metrics=false",
    ...(s.solana
      ? ["--grph.solana-rpc-listen=127.0.0.1:" + (p["evm-http"] + 3)]
      : []),
    "--grph.rpc-tls-listen=" +
      (s.gateway ? "127.0.0.1:" + (p["evm-http"] + 2) : "off"),
  ];
}

// A VM can report its first sample before grphd has opened its sockets.
export async function verifyServices(v, measure) {
  const p = v.ports,
    s = v.services;
  const expected = portsForServices(p, s);
  const optional = [
    p.grpc,
    p.rest,
    p["evm-ws"],
    p["evm-http"],
    p["evm-http"] + 2,
    p["evm-http"] + 3,
  ];
  if (v.indexing !== (s.indexer ? "on" : "off"))
    throw Error(
      "Transaction indexing did not match the selection. Startup cancelled.",
    );
  for (let i = 0; i < 16; i++) {
    const sample = await measure();
    if (sample?.loopback === false)
      throw Error("A node listener is not private. Startup cancelled.");
    if (sample?.loopback && sample.ports?.includes(p.rpc)) {
      if (
        optional.some(
          (port) => sample.ports.includes(port) && !expected.includes(port),
        )
      )
        throw Error("An unselected service started. Startup cancelled.");
      if (expected.every((port) => sample.ports.includes(port))) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw Error(
    "Could not verify private service ports for " +
      v.name +
      ". Check the listener permissions and launch log.",
  );
}
