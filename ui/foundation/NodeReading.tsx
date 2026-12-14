import type { Reading } from "./types";
export type { Host, Reading } from "./types";
import { useState, type ReactNode } from "react";
import { Copy, Server, ShieldCheck } from "lucide-react";
import { hostLabel } from "./RunLocation";
import "./node-reading.css";

function bytes(n?: number) {
  if (n == null || !Number.isFinite(n)) return "Unavailable";
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log2(n || 1) / 10)));
  return (
    Number((n / 1024 ** unit).toFixed(1)) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][unit]
  );
}
function Rpc({ url, label }: { url: string; label?: string }) {
  const [result, set] = useState("");
  return (
    <span className="nr-url">
      <span>{url}</span>
      <button
        type="button"
        aria-label={"Copy " + (label ?? url)}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            set("Copied");
          } catch {
            set("Select URL to copy");
          }
          setTimeout(() => set(""), 2200);
        }}
      >
        <Copy />
      </button>
      <small role="status">{result}</small>
    </span>
  );
}
export function NodeReading({
  node: v,
  role,
  walletNetwork,
  onExplorer,
  onSolana,
  founder = false,
  children,
}: {
  node: Reading;
  role: string;
  walletNetwork: { chain: string; evm: number; bootstrap?: string[] };
  onSolana?: (start: boolean) => Promise<void>;
  onExplorer?: (start: boolean) => Promise<void>;
  founder?: boolean;
  children?: ReactNode;
}) {
  const r = v.resources,
    h = v.observedHeight ?? v.height,
    online = h !== undefined;
  const validator = role === "validator",
    inactive = validator && v.votingPower === "0";
  const healthy =
    online && !v.syncing && (!founder || !inactive) && (founder || !!v.peers);
  const state = !online
    ? v.running
      ? "RPC unavailable"
      : "Offline"
    : v.syncing
      ? "Syncing"
      : founder
        ? inactive
          ? "No power"
          : "Online"
        : v.peers === undefined
          ? "Peers unknown"
          : v.peers
            ? "Connected"
            : walletNetwork.bootstrap
              ? "Waiting for bootstrap peer"
              : "Waiting for founder";
  const sockets =
    online && r?.ports?.includes(v.ports.rpc) ? r.ports : undefined;
  const endpoints = [
    ["EVM HTTP", v.ports["evm-http"], "http"],
    ["EVM WebSocket", v.ports["evm-ws"], "ws"],
    ["Cosmos gRPC", v.ports.grpc, ""],
    ["Cosmos REST", v.ports.rest, "http"],
    ["Solana RPC", v.ports["evm-http"] + 3, "http"],
    ["TLS gateway", v.ports["evm-http"] + 2, "https"],
  ] as const;
  const active = endpoints.filter(([, port]) => sockets?.includes(port));
  const indexState = !online
    ? "Stopped"
    : v.indexing === "on"
      ? "On"
      : v.indexing === "off"
        ? "Off"
        : "Unknown";
  const rpc = "http://127.0.0.1:" + v.ports.rpc;
  const evmPort = v.ports["evm-http"];
  const evm = sockets?.includes(evmPort);
  const rest = sockets?.includes(v.ports.rest);
  const solana =
    evm && rest
      ? sockets?.includes(evmPort + 3)
        ? "http://127.0.0.1:" + (evmPort + 3)
        : v.solanaAdapter?.url
      : undefined;
  const gateway =
    evm && rest && sockets?.includes(evmPort + 2)
      ? "https://127.0.0.1:" + (evmPort + 2)
      : undefined;
  const walletRows = [
    [
      "Web3 · EVM RPC",
      evm ? (gateway ?? "http://127.0.0.1:" + evmPort) : undefined,
      "Enable EVM RPC",
    ],
    ["Cosmos SDK · CometBFT RPC", gateway ? gateway + "/comet" : rpc, ""],
    [
      "Cosmos SDK · REST",
      rest ? (gateway ?? "http://127.0.0.1:" + v.ports.rest) : undefined,
      "Enable Cosmos REST and gRPC",
    ],
    [
      "Solana · Graphene RPC",
      solana ?? (gateway ? gateway + "/solana" : undefined),
      "Enable Solana RPC",
    ],
    ...(solana && gateway
      ? [["Solana · HTTPS", gateway + "/solana", ""] as const]
      : []),
  ] as const;
  return (
    <article className="nr" aria-label={v.name}>
      <div className="nr-head">
        <span className="nr-icon">
          {validator ? <ShieldCheck /> : <Server />}
        </span>
        <div className="fd-grow">
          <strong>{v.name}</strong>
          <small>
            {founder
              ? "Founding validator"
              : validator
                ? inactive || !online
                  ? "Validator candidate"
                  : "Validator"
                : role === "rpc"
                  ? "RPC"
                  : role === "archive"
                    ? "Archive"
                    : "Sentry"}{" "}
            · {hostLabel(v.remote)}
          </small>
        </div>
        <span className={"nr-state " + (healthy ? "healthy" : "")}>
          {state}
        </span>
        <div className="nr-controls">{children}</div>
      </div>
      <dl className="nr-readings">
        <div>
          <dt>
            {validator
              ? "Voting power"
              : v.remote
                ? "Consensus RPC · SSH tunnel"
                : "Consensus RPC"}
          </dt>
          <dd>
            {validator ? (v.votingPower ?? "Unavailable") : <Rpc url={rpc} />}
          </dd>
        </div>
        <div>
          <dt>Block height</dt>
          <dd>{h?.toLocaleString() ?? "—"}</dd>
        </div>
        <div>
          <dt>RAM · RSS</dt>
          <dd>{online ? bytes(r?.rss) : "—"}</dd>
        </div>
        <div>
          <dt>Node disk</dt>
          <dd>{bytes(r?.disk)}</dd>
        </div>
      </dl>
      {online && (
        <div className="nr-services">
          {sockets ? (
            r?.loopback ? (
              <b>Loopback only</b>
            ) : (
              <b className="exposed" role="alert">
                Non-loopback listener detected
              </b>
            )
          ) : (
            <span>Listener status unavailable</span>
          )}
          {sockets && (
            <span>
              {active.length
                ? active.map(([label]) => label).join(" · ")
                : "Optional endpoints off"}
            </span>
          )}
          <span>
            Index {indexState.toLowerCase()}
            {r?.indexDisk != null ? " · " + bytes(r.indexDisk) : ""}
          </span>
        </div>
      )}
      <div className="nr-foot">
        <details>
          <summary>Services and node details</summary>
          <section className="nr-explorer" aria-label="Explorer indexer">
            <strong>
              Explorer indexer · {v.explorer?.running ? "Running" : "Off"}
            </strong>
            <p>
              Direct RPC shows recent blocks. For history and statistics, start
              the indexer here and choose Indexed in Explorer settings. It uses
              extra disk on this Foundation computer. Stopping keeps the
              database for next time.
            </p>
            {v.explorer?.enabled && (
              <>
                <b>Explorer RPC URL</b>
                <Rpc
                  label="Explorer RPC URL"
                  url={"http://127.0.0.1:" + evmPort}
                />
              </>
            )}
            {v.explorer?.url && (
              <>
                <p>
                  Indexed height <b>{v.explorer.height ?? "Starting"}</b> · Node
                  height <b>{h ?? "Unavailable"}</b>
                </p>
                <b>Explorer indexer URL</b>
                <Rpc label="Explorer indexer URL" url={v.explorer.url} />
              </>
            )}
            {v.explorer?.error && <p role="alert">{v.explorer.error}</p>}
            {!v.explorer ? (
              <p>Open the latest Foundation console to manage indexing.</p>
            ) : v.explorer.enabled || v.explorer.running ? (
              <button
                type="button"
                disabled={!onExplorer}
                onClick={() => onExplorer?.(!v.explorer?.running)}
              >
                {v.explorer.running ? "Stop" : "Start"} explorer indexer
              </button>
            ) : (
              <p>
                {validator
                  ? "Use a separate RPC node to keep this validator private."
                  : "Start this node with EVM RPC enabled and wait for both local RPC connections."}
              </p>
            )}
          </section>
          <section className="nr-wallet" aria-label="Wallet connections">
            <strong>Wallet connections</strong>
            <p>
              Web3 chain ID <b>{walletNetwork.evm}</b> · Cosmos chain ID{" "}
              <b>{walletNetwork.chain}</b> · Currency <b>GRPH</b>
            </p>
            {!online ? (
              <p>
                {v.running
                  ? "Waiting for the node to respond."
                  : "Start this node to see its wallet URLs."}
              </p>
            ) : !sockets || !r?.loopback ? (
              <p>
                Wallet URLs are hidden until the private listeners are verified.
              </p>
            ) : (
              <>
                {walletRows.map(([label, url, hint]) => (
                  <div key={label} className="nr-service">
                    <strong>{label}</strong>
                    {url ? (
                      <Rpc key={url} url={url} label={label + " URL"} />
                    ) : (
                      <span>{hint}</span>
                    )}
                  </div>
                ))}
                {v.solanaAdapter && (
                  <div>
                    <p>
                      Run a private Solana HTTP adapter on this computer without
                      restarting the node. It stops when Foundation closes.
                    </p>
                    <button
                      type="button"
                      disabled={!onSolana}
                      onClick={() => onSolana?.(!v.solanaAdapter?.running)}
                    >
                      {v.solanaAdapter.running ? "Stop" : "Start"} Solana RPC
                    </button>
                  </div>
                )}
                <p>
                  Use a wallet on this computer
                  {v.remote ? " with the SSH tunnel open" : ""}.{" "}
                  {gateway
                    ? "Your wallet must trust the gateway certificate. The Solana route supports the Graphene wallet program."
                    : "Cosmos wallets need both RPC and REST. Choose optional services at the next " +
                      (founder ? "network launch." : "node restart.")}
                </p>
              </>
            )}
          </section>
          {endpoints.map(([label, port, protocol]) => (
            <div key={label} className="nr-service">
              <strong>{label}</strong>
              {!online ? (
                "Stopped"
              ) : !sockets ? (
                "Unknown"
              ) : sockets.includes(port) ? (
                <Rpc
                  url={(protocol ? protocol + "://" : "") + "127.0.0.1:" + port}
                />
              ) : (
                "Off"
              )}
            </div>
          ))}
          <div className="nr-service">
            <strong>Transaction index · {indexState}</strong>
            <span>
              {r?.indexDisk != null
                ? bytes(r.indexDisk) + " on disk"
                : "No disk reading"}
            </span>
          </div>
          <p>
            These services run inside the node and share its RAM and storage.
            The index directory is included in node disk usage. Turning indexing
            off keeps existing data.
          </p>
          {validator && (active.length > 0 || v.indexing === "on") && (
            <p>
              For a lean validator, turn off optional services at the next{" "}
              {founder ? "network launch" : "restart"}.
            </p>
          )}
          <dl className="nr-more">
            <div>
              <dt>Consensus RPC</dt>
              <dd>
                <Rpc url={rpc} />
              </dd>
            </div>
            <div>
              <dt>Peer port</dt>
              <dd>{v.ports.p2p}</dd>
            </div>
            <div>
              <dt>Latest block</dt>
              <dd>
                {online && h && v.latestBlockTime
                  ? new Date(v.latestBlockTime).toLocaleString()
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Host disk available</dt>
              <dd>
                {bytes(r?.free)}
                {r?.total ? " of " + bytes(r.total) : ""}
              </dd>
            </div>
            {r?.cpu != null && (
              <div>
                <dt>CPU · process uptime</dt>
                <dd>
                  {r.cpu}% · {r.elapsed}
                </dd>
              </div>
            )}
            <div>
              <dt>Peer ID</dt>
              <dd>{v.id}</dd>
            </div>
            {validator && v.validatorAddress && (
              <div>
                <dt>Consensus address</dt>
                <dd>{v.validatorAddress}</dd>
              </div>
            )}
          </dl>
          <p>
            URLs are local to the console host
            {v.remote ? " and require an active SSH tunnel" : ""}. Disk counts
            this node’s directory and refreshes once a minute. RAM is resident
            process memory.
          </p>
          {v.remote && !r && (
            <p>
              VM measurements require a running session started from this
              console.
            </p>
          )}
        </details>
        {v.peers != null && (
          <small>
            {v.peers} {walletNetwork.bootstrap ? "bootstrap" : "founder"} peer
            {v.peers === 1 ? "" : "s"} · {v.peerCount} total
          </small>
        )}
      </div>
    </article>
  );
}
