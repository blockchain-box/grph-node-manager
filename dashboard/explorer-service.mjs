import { execFile, spawn } from "node:child_process";
import { access, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { userInfo } from "node:os";
import { join, dirname } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
const exec = promisify(execFile);
const env = { PATH: process.env.PATH, HOME: userInfo().homedir, LC_ALL: "C" };
const local = (p) => "http://127.0.0.1:" + p;
async function prepare(db, source, binary) {
  try {
    await access(binary);
  } catch {
    try {
      await mkdir(dirname(binary), { recursive: true, mode: 0o700 });
      await exec("go", ["build", "-mod=readonly", "-o", binary, "."], {
        cwd: source,
        env,
        timeout: 240000,
      });
    } catch {
      throw Error(
        "Build grph/indexer with Go in the adjacent grph checkout, then retry.",
      );
    }
  }
  try {
    if (!(await lstat(db)).isDirectory())
      throw Error("Invalid index directory.");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const tmp = await mkdtemp(db + "-");
    try {
      await exec(
        "initdb",
        [
          "-D",
          tmp,
          "-U",
          "postgres",
          "--auth-local=trust",
          "--auth-host=reject",
          "--no-locale",
          "--encoding=UTF8",
        ],
        { env, timeout: 60000 },
      );
      await rename(tmp, db);
    } catch {
      throw Error(
        "Cannot initialize the explorer database. Install PostgreSQL tools on the Foundation computer and check free disk space.",
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
}
function worker(cmd, args, settings = env) {
  const child = spawn(cmd, args, {
    env: settings,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let error = "",
    ended = false;
  child.stderr.on("data", (chunk) => {
    error = (error + chunk).slice(-1024);
  });
  child.on("error", (e) => {
    error = e.message;
  });
  const done = new Promise((resolve) =>
    child.once("close", () => {
      ended = true;
      resolve();
    }),
  );
  return {
    check() {
      if (ended)
        throw Error(
          cmd === "postgres"
            ? "PostgreSQL could not start. Check the installed version and database access."
            : "Explorer exited. Check genesis, RPC and database settings. " +
                error.trim().slice(-240),
        );
    },
    async stop() {
      if (!ended) child.kill(cmd === "postgres" ? "SIGINT" : "SIGTERM");
      await done;
    },
  };
}
async function waitFor(child, check, message) {
  for (let i = 0; i < 100; i++) {
    child.check();
    try {
      await check();
      child.check();
      return;
    } catch {}
    await delay(150);
  }
  throw Error(message);
}
async function json(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(2000),
    redirect: "error",
  });
  if (!res.ok) throw Error("Service unavailable");
  return res.json();
}
export function explorerService({ rootDirectory, runtimeDirectory }) {
  const source = join(rootDirectory, "..", "grph", "indexer");
  const binary = join(runtimeDirectory, "grph-explorer-indexer");
  const running = new Map(),
    errors = new Map();
  async function stop(id) {
    const s = running.get(id);
    if (!s) return;
    return (s.closing ??= (async () => {
      clearInterval(s.timer);
      await s.index?.stop();
      await s.pg?.stop();
      if (s.socket) await rm(s.socket, { recursive: true, force: true });
      running.delete(id);
    })());
  }
  function annotate(data) {
    for (const v of [...data.validators, ...(data.nodes ?? [])]) {
      const p = v.ports,
        r = v.resources,
        s = running.get(v.id);
      const enabled = !!(
        Number.isInteger(p?.history) &&
        p.history > 0 &&
        p.history <= 65535 &&
        (v.height ?? v.observedHeight) != null &&
        r?.loopback &&
        r.ports?.includes(p.rpc) &&
        r.ports.includes(p["evm-http"])
      );
      v.explorer = {
        enabled,
        running: !!s?.url,
        url: s?.url,
        height: s?.height,
        error: errors.get(v.id),
      };
    }
  }
  async function start(data, v, dir, genesis, available) {
    if (!v.explorer.enabled || !/^[a-f0-9]{40}$/i.test(v.id))
      throw Error("Start this node with EVM RPC enabled first.");
    if (running.has(v.id)) throw Error("Explorer already active.");
    const p = v.ports,
      comet = local(p.rpc),
      base = local(p.history);
    const verify = async () => {
      const info = (await json(comet + "/status")).result.node_info;
      if (info.id !== v.id || info.network !== data.chain)
        throw Error("The RPC node has changed.");
    };
    await verify();
    await available(p.history);
    if (data.nodes?.includes(v) && !/^[a-z0-9][a-z0-9_-]*$/i.test(v.name))
      throw Error("Invalid node name.");
    const db = join(
      dir,
      ...(data.nodes?.includes(v)
        ? ["followers", v.name, "explorer-db"]
        : ["explorer-" + v.id]),
    );
    const s = {};
    running.set(v.id, s);
    errors.delete(v.id);
    try {
      await prepare(db, source, binary);
      if (s.closing) throw Error("Explorer startup cancelled.");
      s.socket = await mkdtemp("/tmp/grph-pg-");
      s.pg = worker("postgres", [
        "-D",
        db,
        "-h",
        "",
        "-k",
        s.socket,
        "-p",
        "5432",
      ]);
      await waitFor(
        s.pg,
        () =>
          exec("pg_isready", ["-h", s.socket, "-p", "5432", "-U", "postgres"], {
            env,
          }),
        "PostgreSQL did not become ready.",
      );
      await verify();
      if (s.closing) throw Error("Explorer startup cancelled.");
      s.index = worker(binary, [], {
        ...env,
        GRPH_COMET_RPC: comet,
        GRPH_EVM_RPC: local(p["evm-http"]),
        GRPH_EVM_CHAIN_ID: String(data.evm),
        GRPH_HISTORY_LISTEN: "127.0.0.1:" + p.history,
        GRPH_GENESIS_FILE: genesis,
        GRPH_GENESIS_HASH: data.digest,
        GRPH_ABI_DIR: join(source, "../x"),
        DATABASE_URL:
          "host=" +
          s.socket +
          " port=5432 dbname=postgres user=postgres sslmode=disable",
      });
      async function poll() {
        s.index.check();
        s.pg.check();
        const status = await json(
          base + "/graphene-evm/graphene/explorer/v1/status",
        );
        if (Number(status.chainId) !== data.evm)
          throw Error("Wrong explorer chain");
        s.height = status.indexedHeight;
      }
      await waitFor(
        s.index,
        poll,
        "Explorer did not report this chain. Check the EVM RPC and genesis.",
      );
      if (s.closing) throw Error("Explorer startup cancelled.");
      s.url = base + "/explorer/graphql";
      let failed = 0;
      s.timer = setInterval(async () => {
        try {
          await verify();
          await poll();
          failed = 0;
        } catch {
          if (++failed >= 3 && running.get(v.id) === s && !s.closing) {
            errors.set(
              v.id,
              "Explorer stopped after losing contact with this node or its database.",
            );
            await stop(v.id);
          }
        }
      }, 5000);
    } catch (e) {
      await stop(v.id);
      throw e;
    }
  }
  return {
    annotate,
    start,
    stop,
    active: (id) => (id ? running.has(id) : running.size > 0),
    stopAll: () => Promise.all([...running.keys()].map(stop)),
  };
}
