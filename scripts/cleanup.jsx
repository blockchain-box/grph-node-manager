import { useState } from "react";

const scopes = {
  localNetwork: [
    "Reset network",
    "Erase this network’s local nodes, signing keys, generated genesis files and dashboard records. Other networks and shared cloud credentials stay in place.",
  ],
  reset: [
    "Reset node",
    "Stop the service and erase chain databases and snapshots. Keep keys, signing state and configuration. Start again to replay blocks from genesis.",
  ],
  node: [
    "Delete node",
    "Remove the entire node directory, including binaries, configuration, local keys, logs and data. Keep the host.",
  ],
  infrastructure: [
    "Delete node and infrastructure",
    "Destroy the entire dedicated VM and everything on its local disk. Requires a managed Hetzner or DigitalOcean VM with no attached volumes.",
  ],
  network: [
    "Delete network",
    "Remove every managed node and local key for this network on the selected hosts. Keep the machines.",
  ],
  factory: [
    "Factory reset",
    "Remove all managed nodes and local keys across all four networks on the selected hosts. Keep the machines.",
  ],
};
const hostKey = (t) =>
  t.host ? t.user + "@" + t.host + ":" + (t.port || 22) : "Home";

export function Cleanup({
  localNetwork,
  node,
  saved,
  execute,
  busy,
  setBusy,
  forget,
}) {
  const [network,setNetwork]=useState("");
  const [scope, setScope] = useState(localNetwork ? "localNetwork" : "reset");
  const [loss, setLoss] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [include, setInclude] = useState(false);
  const [clear, setClear] = useState(false);
  const [review, setReview] = useState(null);
  const [confirmation, setConfirmation] = useState("");
  const [exit, setExit] = useState(false);
  const [dedicated, setDedicated] = useState(false);
  const [message, setMessage] = useState(null);
  const bulk = scope === "network" || scope === "factory";
  const hosts = new Map([[hostKey(node.target), node.target]]);
  if (bulk && include) {
    hosts.set("Home", { type: "home" });
    for (const p of saved) {
      if (scope === "network" && node.network !== p.network) continue;
      if (!hosts.has(hostKey(p.target))) hosts.set(hostKey(p.target), p.target);
    }
  }
  function invalidate() {
    setMessage(null);
    setReview(null);
    setConfirmation("");
    setLoss(false);
    setRecovery(false);
    setExit(false);
    setDedicated(false);
  }
  async function submit(apply) {
    invalidate();
    setBusy(true);
    try {
      const request = apply
        ? {
            action: "cleanup-apply",
            ticket: review.ticket,
            confirmation,
            validatorExit: exit,
            confirmLocalLoss: loss,
            confirmRecovery: recovery,
            dedicated,
          }
        : localNetwork
          ? { action: "cleanup-preview", scope: "local-network",network }
          : {
              action: "cleanup-preview",
              scope,
              network: node.network,
              name: node.name,
              targets: [...hosts.values()],
              clearSettings: scope === "factory" && clear,
            };
      const response = JSON.parse((await execute(request)).stdout);
      if (!apply) {
        setReview(response);
        return;
      }
      if (!response.completed) throw Error("Cleanup was not confirmed.");
      if (localNetwork) forget(p=>p.network===network && ["home","local"].includes(p.target.type));
      else if (scope !== "reset")
        forget((p) =>
          review.hosts.some(
            (h) =>
              hostKey(h.target) === hostKey(p.target) &&
              (scope === "factory" ||
                (p.network === node.network &&
                  (scope === "network" || p.name === node.name))),
          ),
        );
      setMessage({
        text:
          scope === "reset"
            ? "Node reset. Use Manage → Start to replay blocks."
            : localNetwork
              ? network.toUpperCase()+" reset complete. Reload the dashboard to start fresh. No remote servers were deleted."
              : "Removed " +
                response.count +
                " node(s) and " +
                review.files.length +
                " dashboard file(s). Refresh the dashboard to update all views.",
      });
    } catch (error) {
      setMessage({
        error: true,
        text:
          error.message +
          (apply
            ? " Some resources may already be gone. Preview again before retrying."
            : ""),
      });
    } finally {
      setBusy(false);
    }
  }
  const needsExit = review?.validators && scope !== "reset";
  return (
    <section className="gp-clean" aria-label="Permanent cleanup">
      {localNetwork ? (
        <label>Network to reset
          <select value={network} onChange={event=>{invalidate();setNetwork(event.target.value)}}>
            <option value="" disabled>Choose a network</option>
            <option value="local">Local</option>
            <option value="dev">Dev · Development</option>
            <option value="test">Test · Staging</option>
            <option value="main">Main · Production</option>
          </select>
        </label>
      ) : (
        <label>
          Cleanup action
          <select
            value={scope}
            onChange={(e) => {
              invalidate();
              setInclude(false);
              setClear(false);
              setScope(e.target.value);
            }}
          >
            {Object.entries(scopes)
              .filter(([id]) => id !== "localNetwork")
              .map(([id, [label]]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
          </select>
        </label>
      )}
      <p>{scopes[scope][1]}</p>
      {bulk && (
        <>
          <label className="gp-approve">
            <input
              type="checkbox"
              checked={include}
              onChange={(e) => {
                invalidate();
                setInclude(e.target.checked);
              }}
            />
            Include home and recent hosts from this browser
          </label>
          <p>
            Inspecting {[...hosts.keys()].join(", ")}. Node name is ignored. Add
            any missing hosts separately.
          </p>
        </>
      )}
      {scope === "factory" && (
        <label className="gp-approve">
          <input
            type="checkbox"
            checked={clear}
            onChange={(e) => {
              invalidate();
              setClear(e.target.checked);
            }}
          />
          Also erase this dashboard’s saved credentials and activity history
        </label>
      )}
      {localNetwork ? (
        <p>
          This includes the listed folders and their contents. Stop Compose
          services and retire remote hosts first. Deleting SSH keys and
          infrastructure records can leave running servers inaccessible and
          billable. External backups and on-chain records remain.
        </p>
      ) : (
        <p>
          Only GRPH manager installations are scanned. Compose deployments,
          external backups, DNS, wallets and on-chain records require separate
          management.
        </p>
      )}
      <button type="button" disabled={localNetwork&&!network} onClick={() => submit(false)}>
        {busy ? "Working…" : "Preview cleanup"}
      </button>
      {message && (
        <pre role={message.error ? "alert" : "status"}>{message.text}</pre>
      )}
      {review && (
        <div className="gp-review" aria-live="polite">
          <strong>Review permanent changes{localNetwork?" · "+network.toUpperCase():""}</strong>
          {review.hosts.map((h, i) => (
            <div key={i}>
              <b>
                {hostKey(h.target)} · {h.host}
              </b>
              {!h.nodes.length && <p>No managed nodes found in {h.root}.</p>}
              {h.nodes.map((n) => (
                <div key={n.dir}>
                  <p>
                    {n.network}/{n.name} · {n.role} ·{" "}
                    {n.loaded ? "Stop" : "Inactive"} {n.unit}
                  </p>
                  {n.paths.map((path) => (
                    <code key={path}>{path}</code>
                  ))}
                </div>
              ))}
            </div>
          ))}
          {review.files.length > 0 && (
            <details open>
              <summary>
                {review.files.length} dashboard {review.files.length===1?"path":"paths"} ·{" "}
                {review.files.reduce((n, f) => n + f.count, 0)} files
              </summary>
              {review.files.map((f) => (
                <code key={f.path}>
                  {f.path}
                  {f.directory ? " / (" + f.count + " files)" : ""}
                </code>
              ))}
            </details>
          )}
          {localNetwork && (review.files.length>0 || review.hosts.some(h=>h.nodes.length)) && (
            <label className="gp-approve">
              <input
                type="checkbox"
                checked={loss}
                onChange={(e) => setLoss(e.target.checked)}
              />
              I have stopped local workloads, verified validator exits and
              checked remote resources. I accept losing local keys, genesis
              data, infrastructure state and recovery archives.
            </label>
          )}
          {review.recovery && (
            <label className="gp-approve">
              <input
                type="checkbox"
                checked={recovery}
                onChange={(e) => setRecovery(e.target.checked)}
              />
              Erase the listed Alchemy recovery phrase file. I understand this
              may permanently remove access to the wallet.
            </label>
          )}
          {review.vm && (
            <label className="gp-approve">
              <input
                type="checkbox"
                checked={dedicated}
                onChange={(e) => setDedicated(e.target.checked)}
              />
              Destroy the dedicated {review.vm.provider} VM {review.vm.name} (#
              {review.vm.id}, {review.vm.ip}). No other workload uses it.
            </label>
          )}
          {needsExit && (
            <label className="gp-approve">
              <input
                type="checkbox"
                checked={exit}
                onChange={(e) => setExit(e.target.checked)}
              />
              I verified that all affected validators have exited the active set
              on-chain.
            </label>
          )}
          {(
            review.files.length > 0 ||
            review.hosts.some((h) => h.nodes.length)) && (
            <>
              <label>
                Type {review.phrase} to confirm
                <input
                  autoComplete="off"
                  spellCheck={false}
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="gp-remove"
                disabled={
                  confirmation !== review.phrase ||
                  (localNetwork && !loss) ||
                  (review.recovery && !recovery) ||
                  (needsExit && !exit) ||
                  (review.vm && !dedicated)
                }
                onClick={() => submit(true)}
              >
                {scopes[scope][0]} permanently
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
