import NodeLogs from "./NodeLogs";
import BackupButton from "./BackupButton";
import RemoveData from "./RemoveData";
import { NodeServices, selection } from "./NodeServices";
import RunLocation, { hostLabel, useLocationChoice } from "./RunLocation";
import {
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Server, ArrowRight } from "lucide-react";
import { request } from "./runtime";
import type { Network, Reading } from "./types";

import { NodeReading } from "./NodeReading";
type Backup = {
  id: string;
  name: string;
  chain: string;
  digest: string;
  created: string;
  height: string;
  address: string;
};
export type ProfileNodesProps = {
  vault: boolean;
  onRemoved: (scope: string) => void;
  profile: Network;
  network: string;
  adding: boolean;
  refresh: () => Promise<unknown>;
  onBusy: (busy: boolean) => void;
};
type ParticipantJoin = {
  preview?: Network;
  source: { manifestUrl: string; publicKey: string; revision?: string };
  inspect: () => Promise<void>;
  releaseFields: (busy: boolean, verify: () => void) => ReactNode;
  PeerAccess: ComponentType<{ profile: Network; optional?: boolean }>;
  readAccess: (fields: FormData) => unknown;
};
type Props = ProfileNodesProps & {
  join?: ParticipantJoin;
  ValidatorServices?: ComponentType<{
    network: string;
    profile: Network;
    busy: boolean;
    onBusy: (busy: boolean) => void;
    refresh: () => Promise<unknown>;
  }>;
};
export default function ProfileNodes({
  profile: currentProfile,
  vault,
  network,
  adding,
  refresh,
  onBusy,
  onRemoved,
  join,
  ValidatorServices,
}: Props) {
  const joining = !!join && !currentProfile.digest;
  const profile = (joining ? join.preview : undefined) ?? currentProfile;
  const participant = !!join && !!profile.participant;
  const bootstrap = join ? profile.bootstrap : undefined;
  const PeerAccess = join?.PeerAccess;
  const location = useLocationChoice();
  const base = "/foundation/" + network + "/";
  const navigate = useNavigate();
  const [operation, choose] = useState("");
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const route = useLocation();
  const [error, setError] = useState<string>(
    route.state?.explorerWarning ?? "",
  );
  const [role, setRole] = useState("rpc");
  const restoring = adding && role === "restore";
  const [choices, setChoices] = useState<Backup[]>();
  const [backupId, setBackupId] = useState("");
  const backup = choices?.find(
    (r) =>
      r.id === backupId &&
      r.chain === profile.chain &&
      r.digest === profile.digest,
  );
  async function loadChoices(form: HTMLFormElement) {
    const field = form.elements.namedItem("password") as HTMLInputElement;
    if (!field?.value)
      return setError("Enter your Vault passphrase to find matching backups.");
    setBusy(true);
    setError("");
    setChoices(undefined);
    setBackupId("");
    try {
      const list = await request<Backup[]>("/foundation/vault", {
        method: "POST",
        body: JSON.stringify({
          action: "validatorChoices",
          network,
          digest: profile.digest,
          password: field.value,
        }),
      });
      setChoices(list);
    } catch (e) {
      field.value = "";
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const [message, setMessage] = useState("");
  const members = profile.nodes || [];
  const live =
    joining || !!bootstrap || profile.validators.some((v) => v.height);
  async function inspect() {
    if (!join) return;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      await join.inspect();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  if (!profile.nodes)
    return (
      <div className="fd-note">
        This console manages founders. Reopen Open GRPH rehearsal.command to add
        and manage nodes in the current console. Keep this window available to
        stop your founder.
      </div>
    );
  function changeService(v: Reading, start: boolean, service = "Explorer") {
    return request("/foundation/profiles/" + network, {
      method: "POST",
      body: JSON.stringify({
        name: v.name,
        id: v.id,
        action: (start ? "start" : "stop") + service,
        digest: profile.digest,
      }),
    });
  }
  async function submit(event: FormEvent<HTMLFormElement>, action: string) {
    event.preventDefault();
    if (action !== "stopNode" && !profile.serviceSelection)
      return setError(
        "Open the updated Foundation dashboard to apply private service settings.",
      );
    if (restoring && !backup)
      return setError("Select a matching backup first.");
    if (adding && location.target && !location.checked)
      return setError("Check the SSH connection first.");
    const form = event.currentTarget,
      fields = new FormData(form);
    const name = String(fields.get("name") || selected);
    const password = fields.get("password");
    form
      .querySelectorAll<HTMLInputElement>("input[type=password]")
      .forEach((input) => (input.value = ""));
    if (adding && location.target?.connection) location.verify("");
    onBusy(true);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const updated = await request<Network>(
        "/foundation/profiles/" + network,
        {
          method: "POST",
          body: JSON.stringify({
            name,
            action,
            role: restoring ? "validator" : role,
            recoveryId: restoring ? backup?.id : undefined,
            approved:
              fields.has("retired") || (!!join && fields.has("approved")),
            access: join?.readAccess(fields),
            source: joining ? join.source : undefined,
            confirmation: fields.get("address"),
            password,
            services: action === "stopNode" ? undefined : selection(fields),
            digest: profile.digest,
            target: adding ? location.target : undefined,
          }),
        },
      );
      let explorerWarning = "";
      if (action !== "stopNode" && fields.has("node-explorer")) {
        setMessage("Node connected. Starting the explorer indexer…");
        try {
          const node = updated.nodes?.find((n) => n.name === name);
          if (!node) throw Error("Refresh Nodes and retry in node details.");
          await changeService(node, true);
        } catch (e) {
          explorerWarning =
            name +
            " connected. Explorer indexer did not start. " +
            (e as Error).message;
        }
      }
      await refresh();
      select("");
      setMessage("");
      setError(explorerWarning);
      if (adding) navigate(base + "nodes", { state: { explorerWarning } });
      else
        setMessage(
          name +
            (action === "stopNode"
              ? " stopped."
              : bootstrap
                ? " connected to a signed peer."
                : " connected. A block matches the founder."),
        );
    } catch (e) {
      setError((e as Error).message);
      await refresh();
    } finally {
      onBusy(false);
      setBusy(false);
    }
  }
  function serviceAction(v: Reading, service = "Explorer") {
    if (busy) return undefined;
    return async (start: boolean) => {
      setBusy(true);
      onBusy(true);
      setError("");
      setMessage(
        service === "Solana"
          ? "Updating Solana RPC…"
          : start
            ? "Preparing local PostgreSQL and the explorer indexer…"
            : "Stopping the explorer indexer…",
      );
      try {
        await changeService(v, start, service);
        await refresh();
        setMessage(
          service === "Solana"
            ? v.name + " Solana RPC " + (start ? "started." : "stopped.")
            : v.name +
                " explorer indexer " +
                (start
                  ? "started. Copy its GraphQL URL in node details."
                  : "stopped."),
        );
      } catch (e) {
        setMessage("");
        setError((e as Error).message);
      } finally {
        onBusy(false);
        setBusy(false);
      }
    };
  }
  const feedback = (
    <>
      {error && (
        <div role="alert" className="fd-note warn">
          {error}
        </div>
      )}
      {busy && (
        <div role="status" className="fd-note">
          {restoring
            ? choices && backup
              ? "Syncing with a temporary identity. The saved signer stays offline until the chain checks pass."
              : "Finding matching backups…"
            : operation === "stopNode"
              ? "Stopping the node…"
              : joining && !join.preview
                ? "Verifying the signed release…"
                : bootstrap
                  ? "Connecting to a signed peer and checking blocks…"
                  : "Connecting to a founder and comparing blocks. This can take a minute."}
        </div>
      )}
      {message && (
        <div role="status" className="fd-note">
          {message}
        </div>
      )}
    </>
  );
  const pass = (
    <label>
      Vault passphrase
      <input
        type="password"
        autoComplete="current-password"
        name="password"
        required
      />
    </label>
  );
  const founderHelp = (
    <Link className="fd-button" to={base + (join ? "nodes" : "create")}>
      {join ? "View validators" : "Open network setup"} <ArrowRight />
    </Link>
  );
  if (adding)
    return (
      <div className="fd-grid">
        <section className="fd-box">
          <h2>Join {profile.label}</h2>
          {!live ? (
            <>
              <p>
                Start a founder first. The new node needs a live peer to
                download and verify blocks.
              </p>
              {founderHelp}
            </>
          ) : (
            <>
              <p>
                Give the node a name. We’ll use this network’s genesis, choose
                free ports{join ? "" : ", issue a peer certificate"} and start
                syncing.
              </p>
              <form onSubmit={(e) => void submit(e, "addNode")}>
                {joining && join.releaseFields(busy, () => void inspect())}
                {join && !vault && (
                  <p>
                    <Link to={base + "vault"}>Create your Vault</Link> before
                    connecting a node.
                  </p>
                )}
                <RunLocation
                  network={network}
                  choice={location}
                  disabled={busy}
                />
                <label>
                  Node name
                  <input
                    name="name"
                    required
                    maxLength={31}
                    pattern="[a-z][a-z0-9\-]{0,30}"
                    placeholder="reader-1"
                  />
                </label>
                <small>
                  Start with a lowercase letter. Use lowercase letters, digits
                  or hyphens.
                </small>
                <label>
                  Node role
                  <select
                    name="role"
                    value={role}
                    disabled={busy}
                    onChange={(e) => {
                      setRole(e.target.value);
                      setChoices(undefined);
                      setBackupId("");
                      setError("");
                    }}
                  >
                    {network !== "main" && !participant && (
                      <option value="restore">
                        Restore validator from Vault
                      </option>
                    )}
                    <option value="rpc">RPC · read the blockchain</option>
                    <option value="archive">
                      Archive · keep historical state
                    </option>
                    <option value="sentry">Sentry · relay blocks</option>
                    {network !== "main" && (
                      <option value="validator">
                        Validator candidate · sync before enrollment
                      </option>
                    )}
                  </select>
                </label>
                <NodeServices
                  offerExplorer
                  role={restoring ? "validator" : role}
                  key={role}
                />
                {role === "validator" && (
                  <p>
                    The node joins without voting power. A separate owner must
                    enroll it before it can validate. No transaction is
                    submitted here.
                  </p>
                )}
                {location.target && (
                  <label className="fd-check">
                    <input type="checkbox" required />
                    Install and start this node on {hostLabel(location.target)}.
                    {restoring
                      ? "After sync, this server receives the private consensus key and last signing state over SSH. Only use a trusted private host."
                      : "It will receive the public genesis and its own peer credentials."}
                  </label>
                )}
                {participant && PeerAccess && (
                  <PeerAccess key={profile.digest} profile={profile} />
                )}
                {(!location.target || location.target.manual) && pass}
                {!participant && (
                  <small>
                    The vault holds this profile’s certificate authority. Each
                    node gets a separate key.
                  </small>
                )}
                {restoring && (
                  <>
                    <p>
                      Restore the consensus identity on {profile.chain}. The
                      replacement gets a new peer key and certificate. It syncs
                      without the saved signer, then compares advancing blocks
                      with a founder before restarting with the saved signing
                      state.
                    </p>
                    <button
                      type="button"
                      className="fd-button"
                      disabled={busy}
                      onClick={(e) => void loadChoices(e.currentTarget.form!)}
                    >
                      Find matching backups
                    </button>
                    {choices?.length === 0 && (
                      <p>
                        No unused validator backups match this genesis. Check
                        Vault for assigned backups and previously restored
                        files.
                      </p>
                    )}
                    {!!choices?.length && (
                      <label>
                        Validator backup
                        <select
                          required
                          disabled={busy}
                          value={backupId}
                          onChange={(e) => setBackupId(e.target.value)}
                        >
                          <option value="">Select a saved validator</option>
                          {choices.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name} ·{" "}
                              {r.height === "0"
                                ? "Never signed"
                                : "Height " + r.height}{" "}
                              · {new Date(r.created).toLocaleString()}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {backup && (
                      <div key={backup.id}>
                        <p>
                          Confirm the consensus address for {backup.name}.
                          Restoring does not enroll a new validator or change
                          voting power.
                        </p>
                        <code style={{ overflowWrap: "anywhere" }}>
                          {backup.address}
                        </code>
                        <label>
                          Type the consensus address
                          <input
                            name="address"
                            required
                            autoComplete="off"
                            pattern={backup.address}
                          />
                        </label>
                        <label className="fd-check">
                          <input type="checkbox" name="retired" required />I
                          permanently disabled the previous signer and automatic
                          restarts, retired every other copy, and verified this
                          is the latest signing state. Two signers can double
                          sign.
                        </label>
                      </div>
                    )}
                  </>
                )}
                {feedback}
                <button
                  className="fd-button primary"
                  disabled={
                    busy ||
                    (!!join && !vault) ||
                    (joining && !join.preview) ||
                    (restoring && !backup) ||
                    (!!location.target && !location.checked)
                  }
                >
                  {restoring
                    ? "Sync and restore validator"
                    : "Add and connect node"}{" "}
                  <ArrowRight />
                </button>
              </form>
            </>
          )}
        </section>
        <section className="fd-box">
          <h2>Connection details</h2>
          <p>New node · {hostLabel(location.target)}</p>
          {(!join || profile.validators.length > 0) && (
            <p>Founders · {hostLabel(profile.remote)}</p>
          )}
          <p>
            {profile.chain}
            {(!join || profile.version) &&
              " · GRPH v" + (profile.version ?? "")}
          </p>
          {profile.validators.map((v) => (
            <div className="fd-row" key={v.name}>
              <Server />
              <div className="fd-grow">
                <strong>{v.name}</strong>
                <p>127.0.0.1:{v.ports.p2p}</p>
              </div>
              <span>{v.height ? "Block " + v.height : "Offline"}</span>
            </div>
          ))}
          {bootstrap?.map((peer) => (
            <p key={peer}>
              <code style={{ overflowWrap: "anywhere" }}>{peer}</code>
            </p>
          ))}
          {join && !profile.digest ? (
            <p>
              Verify the signed release to review its genesis and bootstrap
              peers.
            </p>
          ) : (
            <details open={joining}>
              <summary>Genesis SHA-256</summary>
              <code>{profile.digest}</code>
            </details>
          )}
          <p>Existing nodes keep their original genesis and keys.</p>
          <Link to={base + "nodes"}>View nodes</Link>
        </section>
      </div>
    );
  const backupProps = {
    profile,
    network,
    busy,
    refresh,
    onBusy: (v: boolean) => {
      setBusy(v);
      onBusy(v);
    },
  };
  const online = [...profile.validators, ...members].filter(
    (v) => (v.observedHeight ?? v.height) !== undefined,
  ).length;
  return (
    <section className="fd-box nr-list">
      <div className="fd-heading">
        <div>
          <h2>{profile.label} nodes</h2>
          <small>
            {profile.chain} · GRPH v{profile.version} · {online} of{" "}
            {profile.validators.length + members.length} responding
          </small>
        </div>
        {!participant && <BackupButton {...backupProps} />}
        {!join && (
          <Link className="fd-button" to={base + "create"}>
            Manage network <ArrowRight />
          </Link>
        )}
      </div>
      {!participant && ValidatorServices && (
        <ValidatorServices key={profile.digest} {...backupProps} />
      )}
      {bootstrap ? (
        <details>
          <summary>Bootstrap peers</summary>
          {bootstrap.map((peer) => (
            <p key={peer} style={{ overflowWrap: "anywhere" }}>
              {peer}
            </p>
          ))}
        </details>
      ) : (
        <h3>Founding validators</h3>
      )}
      {profile.validators.map((v) => (
        <NodeReading
          key={v.name}
          node={{ ...v, remote: profile.remote, running: profile.running }}
          onExplorer={participant ? undefined : serviceAction(v)}
          walletNetwork={profile}
          role="validator"
          founder
        >
          {!participant && (
            <>
              <NodeLogs
                key={v.id}
                network={network}
                name={v.name}
                id={v.id}
                digest={profile.digest}
                locked={!!profile.remote?.connection}
                busy={busy}
              />
              <BackupButton {...backupProps} node={v} />
            </>
          )}
        </NodeReading>
      ))}
      <h3>Joined nodes</h3>
      {!members.length && (
        <p>No additional nodes yet. Use Add node to connect to this network.</p>
      )}
      {members.map((v) => {
        const active =
          selected === v.name &&
          (operation === "startNode" ? !v.running : v.owned || v.controllable);
        const stop = operation === "stopNode";
        return (
          <div key={v.id}>
            {v.recovery && (
              <p className="fd-note">
                {v.recovery.pending
                  ? "Restore incomplete. The saved signer has not been cleared to start. Check Vault before removing this temporary node."
                  : "Restored from Vault · " + v.recovery.address}
              </p>
            )}
            <NodeReading
              onSolana={serviceAction(v, "Solana")}
              onExplorer={serviceAction(v)}
              node={v}
              role={v.role}
              walletNetwork={profile}
            >
              <NodeLogs
                key={v.id}
                network={network}
                name={v.name}
                id={v.id}
                digest={profile.digest}
                locked={!!v.remote?.connection}
                busy={busy}
              />
              <BackupButton {...backupProps} node={v} />
              {v.running && !v.owned && !v.controllable ? (
                <small>Control connection unavailable. Retrying…</small>
              ) : active ? (
                <button
                  className="fd-button"
                  disabled={busy}
                  onClick={() => select("")}
                >
                  Cancel
                </button>
              ) : (
                (v.running
                  ? ["Restart", "Stop"]
                  : v.recovery?.pending
                    ? []
                    : ["Start"]
                ).map((label) => (
                  <button
                    key={label}
                    className="fd-button"
                    disabled={busy}
                    onClick={() => {
                      choose(label.toLowerCase() + "Node");
                      select(v.name);
                      setMessage("");
                      setError("");
                    }}
                  >
                    {label}
                  </button>
                ))
              )}
            </NodeReading>
            {active && (
              <form
                className="nr-confirm"
                onSubmit={(e) => void submit(e, operation)}
              >
                {stop ? (
                  <p>Stop {v.name} and keep its chain data and keys?</p>
                ) : live ? (
                  <>
                    {v.running && (
                      <p>
                        Restarting {v.name} interrupts service. If it cannot
                        reconnect, start it again here.
                      </p>
                    )}
                    <NodeServices
                      offerExplorer
                      role={v.role}
                      saved={v.services}
                    />
                    {participant && PeerAccess && (
                      <PeerAccess optional profile={profile} />
                    )}
                    {pass}
                  </>
                ) : (
                  founderHelp
                )}
                {(stop || live) && (
                  <button disabled={busy} className="fd-button primary">
                    {stop
                      ? "Confirm stop"
                      : v.running
                        ? "Confirm restart"
                        : "Start and connect"}
                  </button>
                )}
              </form>
            )}
            <RemoveData
              onRemoved={(scope) => {
                select("");
                setMessage("");
                setError("");
                onRemoved(scope);
              }}
              network={network}
              member={v}
              profile={profile}
              busy={busy}
              onBusy={(value) => {
                setBusy(value);
                onBusy(value);
              }}
              refresh={refresh}
            />
            {selected === v.name && feedback}
          </div>
        );
      })}
      {!participant && (
        <>
          <hr />
          <RemoveData
            onRemoved={onRemoved}
            key={[profile.digest, ...members.map((n) => n.id)].join("-")}
            network={network}
            profile={profile}
            busy={busy}
            onBusy={(value) => {
              setBusy(value);
              onBusy(value);
            }}
            refresh={refresh}
          />
        </>
      )}
      {!selected && feedback}
    </section>
  );
}
