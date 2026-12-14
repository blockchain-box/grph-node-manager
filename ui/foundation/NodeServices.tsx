import { useState } from "react";
import { LockKeyhole } from "lucide-react";
import type { Services } from "./types";
export type { Services } from "./types";
const choices = [
  ["evm", "EVM RPC", "HTTP and WebSocket for wallets and apps."],
  ["grpc", "Cosmos gRPC", "Queries from SDK clients and REST."],
  ["rest", "Cosmos REST", "HTTP queries for apps. Requires gRPC."],
  [
    "indexer",
    "Transaction index",
    "Search transactions by hash and event. Uses extra disk.",
  ],
  [
    "solana",
    "Solana RPC",
    "Private HTTP for Graphene-compatible wallets. Enables EVM RPC, Cosmos REST and gRPC. No TLS gateway needed.",
  ],
  [
    "gateway",
    "TLS gateway",
    "HTTPS for Web3 and Cosmos wallets and the Graphene Solana wallet program. Enables EVM, REST and gRPC.",
  ],
] as const;
export function selection(form: FormData, prefix = "node") {
  return Object.fromEntries(
    choices.map(([key]) => [key, form.has(prefix + "-" + key)]),
  );
}
export function NodeServices({
  role,
  saved,
  offerExplorer = false,
  prefix = "node",
  name,
}: {
  role: string;
  saved?: Services;
  offerExplorer?: boolean;
  prefix?: string;
  name?: string;
}) {
  const rpc = role === "rpc";
  const recommended = {
    evm: rpc,
    grpc: rpc,
    rest: rpc,
    indexer: rpc || role === "archive",
    gateway: false,
    solana: false,
  };
  const [selected, set] = useState<Services>({ ...recommended, ...saved });
  const [explorer, setExplorer] = useState(false);
  function change(key: keyof Services, on: boolean) {
    const next = { ...selected, [key]: on };
    if (on && (key === "gateway" || key === "solana")) {
      next.evm = true;
      next.rest = true;
    }
    if (on && next.rest) next.grpc = true;
    if (!next.grpc) next.rest = false;
    if (!next.rest || !next.evm) {
      next.gateway = false;
      next.solana = false;
    }
    if (!next.evm) setExplorer(false);
    set(next);
  }
  return (
    <fieldset className="node-services">
      <legend>{name ? name + " · " : ""}Optional services</legend>
      <p>
        <LockKeyhole /> Private connections only. Peer traffic and the local
        consensus RPC stay on for sync and monitoring.
      </p>
      <p>
        {rpc
          ? "For an RPC node, enable the APIs your clients use. Keep the index for transaction searches."
          : role === "archive"
            ? "For an archive, keep the index for search. Historical state is stored separately."
            : role === "sentry"
              ? "A sentry only needs peer connections. Leave optional services off."
              : "Validators can vote with all optional services off. Use a separate RPC node for apps."}
      </p>
      <div>
        {choices.map(([key, label, help]) => (
          <label key={key} className="fd-check">
            <input
              name={prefix + "-" + key}
              type="checkbox"
              checked={selected[key]}
              onChange={(e) => change(key, e.target.checked)}
            />
            <span>
              <b>{label}</b>
              <small>{help}</small>
            </span>
          </label>
        ))}
        {offerExplorer && (
          <label className="fd-check">
            <input
              type="checkbox"
              name="node-explorer"
              checked={explorer}
              disabled={!selected.evm}
              onChange={(event) => setExplorer(event.target.checked)}
            />
            <span>
              <b>Explorer indexer</b>
              <small>
                {selected.evm
                  ? "Start a local PostgreSQL database and GraphQL service after the node connects. Uses extra disk on this computer."
                  : "Enable EVM RPC first."}
              </small>
            </span>
          </label>
        )}
      </div>
      <small>
        For optional Explorer history, enable EVM RPC and start the Explorer
        indexer under Services and node details after launch. The transaction
        index is separate. Turning off indexing keeps existing index files.
      </small>
      <button
        type="button"
        onClick={() => {
          setExplorer(false);
          set(recommended);
        }}
      >
        Use recommended settings
      </button>
    </fieldset>
  );
}
