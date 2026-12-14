// Local rehearsal compatibility for signed releases predating the daemon flag.
// The adapter is built separately and never replaces an installed operator file.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync } from "node:fs";
const addr = (port) => "127.0.0.1:" + port;
function eligible(v) {
  const p = v.ports,
    r = v.resources;
  return (
    !v.remote &&
    ["rpc", "archive"].includes(v.role) &&
    v.running &&
    v.height > 0 &&
    r?.loopback &&
    [p.rpc, p.grpc, p.rest, p["evm-http"]].every((port) =>
      r.ports?.includes(port),
    ) &&
    !r.ports.includes(p["evm-http"] + 3)
  );
}
export function localSolana(runtimeDirectory) {
  const binary = join(runtimeDirectory, "grph-solana-rpc");
  const workers = new Map();
  function annotate(data) {
    for (const node of data.nodes ?? []) {
      const worker = workers.get(node.id);
      if (worker || eligible(node))
        node.solanaAdapter = {
          running: !!worker?.ready,
          url: worker?.ready ? worker.url : undefined,
        };
    }
  }
  async function stop(id) {
    const w = workers.get(id);
    if (!w) return;
    clearInterval(w.timer);
    w.child.stdin.end();
    await w.done;
  }
  async function start(data, v, available) {
    if (!eligible(v) || workers.has(v.id))
      throw Error(
        "Choose a running local RPC or archive node with EVM RPC, REST and gRPC enabled.",
      );
    if (!existsSync(binary))
      throw Error(
        "Build the local grph-solana-rpc adapter first. See the Foundation README.",
      );
    const p = v.ports,
      port = p["evm-http"] + 3,
      url = "http://" + addr(port);
    await available(port);
    async function verify() {
      const status = await fetch("http://" + addr(p.rpc) + "/status", {
        signal: AbortSignal.timeout(1800),
        redirect: "error",
      });
      const info = (await status.json()).result.node_info;
      if (info.id !== v.id || info.network !== data.chain)
        throw Error("The RPC node has changed.");
    }
    await verify();
    const child = spawn(binary, [], {
      stdio: ["pipe", "ignore", "ignore"],
      env: {
        GRPH_COMET: addr(p.rpc),
        GRPH_EVM: addr(p["evm-http"]),
        GRPH_REST: addr(p.rest),
        GRPH_SOLANA_RPC_LISTEN: addr(port),
        GRPH_RPC_ORIGINS: "http://localhost:5173,http://127.0.0.1:5173",
      },
    });
    const w = { child, url };
    workers.set(v.id, w);
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    w.done = new Promise((resolve) =>
      child.once("close", () => {
        clearInterval(w.timer);
        workers.delete(v.id);
        resolve();
      }),
    );
    for (let i = 0; i < 40 && workers.has(v.id); i++) {
      await delay(150);
      try {
        const reply = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "getSlot",
            id: 1,
            params: [],
          }),
          signal: AbortSignal.timeout(1200),
          redirect: "error",
        });
        if (
          !Number.isSafeInteger((await reply.json()).result) ||
          !workers.has(v.id)
        )
          continue;
        w.ready = true;
        w.timer = setInterval(
          () =>
            verify().catch(() => {
              if (workers.get(v.id) === w) void stop(v.id);
            }),
          3000,
        );
        return;
      } catch {}
    }
    await stop(v.id);
    throw Error("The local Solana adapter did not report a slot.");
  }
  return {
    annotate,
    start,
    stop,
    stopAll: () => Promise.all([...workers.keys()].map(stop)),
  };
}
