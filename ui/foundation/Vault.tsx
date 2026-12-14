import SecretBrowser, { type Entry } from "./SecretBrowser";
import { Link, useSearchParams } from "react-router-dom";
import CloudAccounts from "./CloudAccounts";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { KeyRound, LockKeyhole, ShieldCheck } from "lucide-react";
import type { NodeInfo } from "./types";
import { request } from "./runtime";

type VaultView = {
  revision: string;
  removed?: number;
  cleanupPending?: boolean;
  backups?: {
    id: string;
    network: string;
    kind: string;
    name?: string;
    created: string;
    external?: boolean;
    reason?: string;
  }[];
  nodeCopies?: {
    id: string;
    network: string;
    name: string;
    created: string;
    digest: string;
    external: boolean;
    available: boolean;
  }[];
  networkCopies?: {
    id: string;
    network: string;
    created: string;
    founders: string[];
    version: string;
    external: boolean;
    occupied: boolean;
    superseded?: boolean;
    manual?: boolean;
    digest: string;
  }[];
  recoveries?: {
    id: string;
    network: string;
    chain: string;
    name: string;
    address: string;
    height: string;
    round: number;
    step: number;
    available: boolean;
    assigned?: string;
    created: string;
    digest: string;
  }[];
  entries?: Entry[];
  peers: { name: string; expires: string; fingerprint: string }[];
  secrets: { name: string; created: string; usage?: string }[];
};
const labels: Record<string, string> = {
  removeInventory: "Remove selected",
  removeBackup: "Remove backup",
  restoreNodeCopy: "Restore node files",
  restoreValidator: "Restore files",
  create: "Create vault",
  backup: "Download backup",
  rekey: "Change passphrase",
  list: "View inventory",
  issue: "Issue certificate",
  renew: "Renew certificate",
  start: "Start with certificate",
  generate: "Generate secret",
  store: "Save secret",
};
function RemovalReview({ view, target }: { view: VaultView; target: string }) {
  const groups = new Map<string, Entry[]>();
  const kept: Entry[] = [];
  const items: Entry[] = [
    ...(view.entries ?? []),
    ...view.secrets.map((s) => ({
      id: "service:" + s.name,
      target: "service:" + s.name,
      label: s.name,
      group: "Service secrets",
      usage: s.usage || "Manual use",
    })),
  ];
  for (const item of items) {
    if (!item.target) {
      kept.push(item);
      continue;
    }
    if (target && item.target !== target) continue;
    const rows = groups.get(item.target) ?? [];
    rows.push(item);
    groups.set(item.target, rows);
  }
  return (
    <>
      <p className="fd-note warn">
        Permanently remove checked credentials from this Vault. External tools
        may still depend on them. This does not revoke access at the provider or
        erase existing backups.
      </p>
      {!target && (
        <strong>Review all groups, including those outside your search.</strong>
      )}
      <div className="cleanup-list">
        {[...groups].map(([id, rows]) => (
          <label key={id} className="fd-check">
            <input type="checkbox" name="ids" value={id} defaultChecked />
            <span>
              <strong>{rows[0].group}</strong>
              <br />
              {rows.map((e) => e.label).join(", ")}
              <small>{rows[0].usage}</small>
            </span>
          </label>
        ))}
      </div>
      {!target && !!kept.length && (
        <details>
          <summary>Keeping {kept.length} protected entries</summary>
          {kept.map((e) => (
            <p key={e.id}>
              {e.group} · {e.label} —{" "}
              {e.reason || "Network or registry credential"}
            </p>
          ))}
        </details>
      )}
      <label className="fd-check">
        <input type="checkbox" name="approved" required />I verified that no
        external service, server or wallet needs the selected credentials.
      </label>
      <label>
        Type REMOVE to confirm
        <input
          name="confirmation"
          pattern="REMOVE"
          required
          autoComplete="off"
        />
      </label>
    </>
  );
}
export default function Vault({
  setup,
  restoreNetworkUrl = (network: string) =>
    "/foundation/" + network + "/vault?restore=network",
  renderCloudflareConnections,
  expires,
  local,
  node,
  nodes,
  select,
  exists,
  refresh,
  issued,
}: {
  setup?: string;
  restoreNetworkUrl?: (network: string) => string;
  renderCloudflareConnections?: (onChange: () => void) => ReactNode;
  expires?: string;
  local: boolean;
  node?: NodeInfo;
  nodes: NodeInfo[];
  select: (name: string) => void;
  exists: boolean;
  refresh: () => void;
  issued: (names: string[]) => void;
}) {
  const [view, setView] = useState<VaultView>();
  const [task, setTask] = useState("");
  const [secret, setSecret] = useState("");
  const [search] = useSearchParams();
  const [tab, setTab] = useState(
    search.get("tab") === "cloudflare" ? "Cloudflare" : "Secrets",
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error?: boolean; text: string }>();
  const backup = view?.backups?.find((b) => b.id === secret);
  function backupButton(id: string) {
    const row = view?.backups?.find((b) => b.id === id);
    if (!row) return null;
    return (
      <div className="backup-cleanup">
        <small>Backup {id.slice(0, 8)}</small>
        {row.reason ? (
          <small>{row.reason}</small>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => choose("removeBackup", id)}
          >
            Remove backup
          </button>
        )}
      </div>
    );
  }
  const peer = view?.peers.find((item) => item.name === node?.name);
  const action = !exists
    ? "create"
    : task ||
      (!view && ["Secrets", "Backups & recovery"].includes(tab) ? "list" : "");
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (task) editor.current?.scrollIntoView({ block: "nearest" });
  }, [task]);

  function choose(task: string, name = "") {
    setTask(task);
    setMessage(undefined);

    setSecret(name);
  }
  useEffect(() => {
    choose("");
  }, [node?.name]);
  async function perform(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password"));
    const next = String(fields.get("next") || "");
    if (
      (action === "create" && password !== fields.get("confirm")) ||
      (action === "rekey" && next !== fields.get("confirm"))
    ) {
      setMessage({ error: true, text: "The two passphrases must match." });
      return;
    }
    if (action === "removeInventory" && !fields.getAll("ids").length) {
      setMessage({ error: true, text: "Select at least one item or cancel." });
      return;
    }
    const name = String(fields.get("name") || secret || node?.name || "");
    const removing = action === "removeInventory" || action === "removeBackup";
    const signal =
      removing || action === "list" ? AbortSignal.timeout(12000) : undefined;
    const call = <T,>(kind: string) =>
      request<T>("/foundation/vault", {
        method: "POST",
        signal,
        body: JSON.stringify({
          action: kind,
          ...(kind === "removeBackup" ? { revision: view?.revision } : {}),
          ...(kind === "removeInventory"
            ? { revision: view?.revision, ids: fields.getAll("ids") }
            : {}),
          password,
          next: kind === "rekey" ? next : undefined,
          name,
          id:
            kind === "removeBackup" ||
            kind === "restoreValidator" ||
            kind === "restoreNodeCopy"
              ? secret
              : undefined,
          confirmation: fields.get("confirmation"),
          approved: fields.has("approved"),
          network: local ? "local" : undefined,
          usage: fields.get("usage"),
          value: kind === "store" ? fields.get("value") : undefined,
        }),
      });
    setBusy(true);
    setMessage(undefined);

    try {
      if (removing) {
        const input = form.querySelector<HTMLInputElement>(
          'input[name="password"]',
        );
        if (input) input.value = "";
      } else form.reset();
      const data = await call<
        VaultView & {
          archive?: string;
          path?: string;
          extraFolder?: string;
        }
      >(action);
      if (action === "backup" && data.archive) {
        const blob = new Blob(
          [Uint8Array.from(atob(data.archive), (c) => c.charCodeAt(0))],
          { type: "application/octet-stream" },
        );
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download =
          "grph-vault-" + new Date().toISOString().slice(0, 10) + ".enc";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        setMessage({
          text: data.extraFolder
            ? "Vault downloaded. Also copy the encrypted folder " +
              data.extraFolder +
              " alongside vault.enc to preserve large network backups."
            : "Encrypted download requested. Keep the backup and its passphrase separate.",
        });
        setTask("");
        return;
      }
      if (action === "rekey") {
        setMessage({
          text: "Passphrase changed. Previous backups still require their original passphrases.",
        });
        setTask("");
        setView(undefined);
        return;
      }
      if (removing && !data.revision) {
        // A console still running the older backend returns only the count.
        choose("");
        setView(undefined);
        setMessage({
          text: "Removal saved. View inventory to check the remaining credentials.",
        });
        return;
      }
      const contents =
        action === "list" || removing ? data : await call<VaultView>("list");
      setView(contents);
      issued(
        contents.peers
          .filter((item) => Date.parse(item.expires) > Date.now())
          .map((item) => item.name),
      );
      if (action === "list") {
        setTask("");
        return;
      }
      setMessage({
        text: (
          {
            create:
              "Vault created. You can now issue a certificate or save a secret.",
            restoreNodeCopy:
              "Restored the private node home to " +
              data.path +
              ". Keep this directory private. No process was started.",
            restoreValidator:
              "Restored private files to " +
              data.path +
              ". Keep this folder secure. No node was started.",
            list: "Inventory loaded. Secret values remain hidden.",
            issue:
              "Certificate issued. Prepare the founding peer before starting.",
            renew:
              "Certificate renewed. Stop the node and use Start with certificate to load it.",
            generate:
              "Generated a 256-bit secret and encrypted it in the vault.",
            store: "Secret encrypted and saved.",
            removeInventory:
              "Removed " +
              data.removed +
              " credential group(s). " +
              ((contents.entries?.filter((i) => i.target).length ?? 0) +
                contents.secrets.length) +
              " entries remain eligible for review.",
            removeBackup: data.cleanupPending
              ? "Backup removed. Some encrypted files could not be cleaned up in network-data."
              : "Backup removed. Check Secrets for credentials now eligible for removal.",
            start:
              "Start requested. Check node status to confirm connectivity.",
          } as Record<string, string>
        )[action],
      });
      setTask("");
      if (!removing) refresh();
    } catch (error) {
      if (
        removing &&
        (signal?.aborted ||
          error instanceof TypeError ||
          error instanceof SyntaxError)
      ) {
        choose("");
        setView(undefined);
        setMessage({
          error: true,
          text: "No confirmation received. Removal may already be saved. View inventory to check what remains before trying again.",
        });
        return;
      }
      if (signal?.aborted) {
        setMessage({
          error: true,
          text: "The inventory took too long to load. Check the dashboard connection and try viewing it again.",
        });
        return;
      }
      setMessage({ error: true, text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="vault-workspace">
      {exists && (
        <div className="vault-tabs">
          {[
            "Secrets",
            "Cloud connections",
            "Cloudflare",
            "Certificates",
            "Backups & recovery",
            "Settings",
          ].map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              disabled={busy}
              onClick={() => {
                choose("");
                setTab(t);
              }}
            >
              {t}
            </button>
          ))}
          {view && (
            <button
              disabled={busy}
              onClick={() => {
                choose("");
                setView(undefined);
                setTab("Secrets");
              }}
            >
              <LockKeyhole />
              Lock inventory
            </button>
          )}
        </div>
      )}
      {message && (
        <div
          className={"fd-note " + (message.error ? "warn" : "")}
          role={message.error ? "alert" : "status"}
        >
          {message.text}
        </div>
      )}
      {exists && !task && tab === "Secrets" && (
        <section className="fd-box vault-catalog">
          <div className="fd-heading">
            <h2>
              <KeyRound />
              Secrets{" "}
              {view && (
                <span>
                  ({(view.entries?.length ?? 0) + view.secrets.length})
                </span>
              )}
            </h2>
            <div className="fd-actions">
              <button disabled={busy} onClick={() => choose("generate")}>
                Generate secret
              </button>
              <button disabled={busy} onClick={() => choose("store")}>
                Save existing token
              </button>
            </div>
          </div>
          {view ? (
            <SecretBrowser
              entries={view.entries ?? []}
              secrets={view.secrets}
              remove={(target) => choose("removeInventory", target)}
            />
          ) : (
            <p>
              View names and usage across all profiles. Values stay hidden until
              you request one.
            </p>
          )}
        </section>
      )}
      {exists &&
        tab === "Cloudflare" &&
        renderCloudflareConnections?.(() => setView(undefined))}
      {exists && tab === "Cloud connections" && (
        <CloudAccounts onChange={() => setView(undefined)} />
      )}
      {exists && tab === "Certificates" && !task && (
        <>
          <section className="fd-box">
            <div className="fd-heading">
              <h2>
                <ShieldCheck />
                Installed node certificates
              </h2>
            </div>
            <p>
              {expires && (
                <>
                  Founder certificates expire{" "}
                  {new Date(expires).toLocaleDateString()}. Stop the network
                  before renewal.{" "}
                </>
              )}
              {setup && (
                <>
                  Manage founders in <Link to={setup}>Network setup</Link>.{" "}
                </>
              )}
              These controls are for separately installed nodes.
            </p>
            {!local ? (
              <div className="fd-note">
                For shared networks, request a certificate from the network
                operator. Use the existing TLS files in advanced tools.
              </div>
            ) : !node || node.incomplete ? (
              <p>Install a local node before issuing its certificate.</p>
            ) : (
              <>
                <label>
                  Local node
                  <select
                    disabled={busy}
                    value={node.name}
                    onChange={(e) => select(e.target.value)}
                  >
                    {nodes
                      .filter((n) => !n.incomplete)
                      .map((n) => (
                        <option key={n.name}>{n.name}</option>
                      ))}
                  </select>
                </label>
                {peer && (
                  <details>
                    <summary>
                      Certificate expires{" "}
                      {new Date(peer.expires).toLocaleDateString()}
                    </summary>
                    <p>SHA-256 fingerprint</p>
                    <code>{peer.fingerprint}</code>
                  </details>
                )}
                {!exists ? (
                  <small>Create your vault first.</small>
                ) : !view ? (
                  <button onClick={() => choose("list")}>
                    Check certificates
                  </button>
                ) : (
                  <div className="fd-actions">
                    <button
                      disabled={busy}
                      onClick={() => choose(peer ? "renew" : "issue")}
                    >
                      {peer ? "Renew certificate" : "Issue certificate"}
                    </button>
                    {peer && (
                      <button
                        disabled={
                          busy ||
                          !!node.halt ||
                          !node.consistent ||
                          (node.tls && !node.managed)
                        }
                        onClick={() => choose("start")}
                      >
                        Start with certificate
                      </button>
                    )}
                  </div>
                )}
                {node.tls && !node.managed && (
                  <p>
                    This node already has external peer files. Manage them in
                    advanced tools.
                  </p>
                )}
              </>
            )}
          </section>
        </>
      )}
      {exists && tab === "Backups & recovery" && !task && (
        <section className="fd-box vault-catalog">
          <div className="fd-heading">
            <h2>Vault backup</h2>
            <button disabled={busy} onClick={() => choose("backup")}>
              Download backup
            </button>
          </div>
          <p>
            Download the encrypted Vault. Create node and network backups from
            Nodes{setup ? " or Network setup" : ""} first.
          </p>
          {view ? (
            <>
              {!view.nodeCopies?.length &&
                !view.networkCopies?.length &&
                !view.recoveries?.length && <p>No recovery copies saved.</p>}
              {!!view.nodeCopies?.length && (
                <section>
                  <h3>Node backups</h3>
                  <p>
                    These are point-in-time copies. A running validator can sign
                    again after a backup. Always verify its latest state before
                    recovery.
                  </p>
                  {view.nodeCopies.map((c) => (
                    <div key={c.id} className="fd-row">
                      <span className="fd-grow">
                        <strong>
                          {c.network} / {c.name}
                        </strong>
                        <small>
                          {new Date(c.created).toLocaleString()} · Genesis{" "}
                          {c.digest.slice(0, 12)}
                        </small>
                        {c.external && (
                          <small>Requires network-data folder</small>
                        )}
                      </span>
                      {c.available ? (
                        <button
                          disabled={busy}
                          onClick={() => choose("restoreNodeCopy", c.id)}
                        >
                          Restore node files
                        </button>
                      ) : (
                        <small>
                          Source installed, already restored or superseded
                        </small>
                      )}
                      {backupButton(c.id)}
                    </div>
                  ))}
                </section>
              )}
              {!!view.networkCopies?.length && (
                <section>
                  <h3>Network recovery</h3>
                  <p>
                    These backups include the ledger and validator homes. Verify
                    that no signer has signed since the backup before restoring.
                  </p>
                  {view.networkCopies.map((c) => (
                    <div className="fd-row" key={c.id}>
                      <span className="fd-grow">
                        <strong>
                          {c.network} · GRPH v{c.version}{" "}
                          {c.manual ? "· On demand" : ""}
                        </strong>
                        <small>
                          {new Date(c.created).toLocaleString()} ·{" "}
                          {c.founders.length} founders · Genesis{" "}
                          {c.digest.slice(0, 12)}
                        </small>
                        {c.external && (
                          <small>
                            Keep the encrypted network-data folder with the
                            Vault backup.
                          </small>
                        )}
                      </span>
                      {c.superseded ? (
                        <small>
                          Already restored or signing state unavailable
                        </small>
                      ) : c.occupied ? (
                        <small>Profile in use</small>
                      ) : (
                        <Link
                          className="fd-button"
                          to={restoreNetworkUrl(c.network)}
                        >
                          Restore network
                        </Link>
                      )}
                      {backupButton(c.id)}
                    </div>
                  ))}
                </section>
              )}
              {!!view.recoveries?.length && (
                <section>
                  <h3>Validator recovery</h3>
                  <p>
                    Each set includes the consensus key, last signed state, peer
                    key and genesis. Download a new encrypted backup after
                    removal.
                  </p>
                  {view.recoveries.map((r) => (
                    <div key={r.id} className="fd-row">
                      <span
                        className="fd-grow"
                        style={{ overflowWrap: "anywhere" }}
                      >
                        <strong>
                          {r.network} / {r.name} · {r.chain}
                        </strong>
                        <small>
                          {r.height === "0"
                            ? "Never signed"
                            : "Height " +
                              r.height +
                              " · round " +
                              r.round +
                              " · step " +
                              r.step}{" "}
                          · {new Date(r.created).toLocaleString()}
                        </small>
                        <small>Consensus address {r.address}</small>
                        <small>Genesis SHA-256 {r.digest}</small>
                      </span>
                      {r.available ? (
                        <button
                          disabled={busy}
                          onClick={() => choose("restoreValidator", r.id)}
                        >
                          Restore files
                        </button>
                      ) : (
                        <small>
                          {r.assigned
                            ? "Assigned to " + r.assigned
                            : "Removal incomplete or newer state saved"}
                        </small>
                      )}
                      {backupButton(r.id)}
                    </div>
                  ))}
                </section>
              )}
            </>
          ) : (
            <p>View inventory to check available recovery copies.</p>
          )}
        </section>
      )}
      {exists && tab === "Settings" && !task && (
        <section className="fd-box">
          <h2>Vault passphrase</h2>
          <p>Keep your previous passphrase for older backups.</p>
          <button onClick={() => choose("rekey")}>Change passphrase</button>
          <details>
            <summary>What is stored here?</summary>
            <p>
              Back up ~/.grph-foundation/vault.enc in this console’s home. Local
              authority keys, peer credentials, owner recovery material, cloud
              credentials and archived entries are encrypted here. Optional
              removal backups can include consensus keys, last signing state and
              the ledger. External signer and release keys stay separate.
            </p>
          </details>
        </section>
      )}
      {action && (
        <div ref={editor} className="fd-box fd-vault editing">
          <h2>
            <LockKeyhole />
            {action === "list" ? "Inventory locked" : labels[action]}
          </h2>
          {!exists ? (
            <p>
              Choose a unique passphrase with at least 14 characters. Save it in
              your password manager. It cannot be recovered here.
            </p>
          ) : (
            <p>
              Enter your passphrase for this operation. The console does not
              remember it.
            </p>
          )}
          {["store", "generate"].includes(action) && (
            <p>
              Use this for service tokens and passwords. Never enter wallet
              seeds or signing keys.
            </p>
          )}
          <form
            key={action + secret + node?.name}
            onSubmit={perform}
            autoComplete="off"
          >
            {action === "removeBackup" && backup && (
              <>
                <strong>
                  {backup.kind} backup · {backup.network} /{" "}
                  {backup.name || "whole network"} ·{" "}
                  {new Date(backup.created).toLocaleString()}
                </strong>
                <p className="fd-note warn">
                  Permanently remove this recovery copy from Vault. You may lose
                  your only way to restore it. Running nodes, separately stored
                  credentials and other recovery copies stay in place. Vault
                  keeps signing positions and state hashes to prevent older
                  copies from becoming eligible.
                </p>
                {backup.external && (
                  <p>
                    Unshared encrypted chunks will be deleted. Earlier Vault
                    downloads that rely on these files need their own
                    network-data copy.
                  </p>
                )}
                <label className="fd-check">
                  <input required type="checkbox" name="approved" />I understand
                  that this backup cannot be restored after removal.
                </label>
                <label>
                  Type REMOVE {secret.slice(0, 8)} to confirm
                  <input name="confirmation" required autoComplete="off" />
                </label>
              </>
            )}
            {action === "removeInventory" && view && (
              <RemovalReview view={view} target={secret} />
            )}
            {action === "issue" && (
              <p>
                Create a unique private key and a 90-day certificate for{" "}
                {node?.name}. The first certificate creates a local authority.
              </p>
            )}
            {action === "renew" && (
              <p>
                Replace the encrypted certificate and key for {node?.name}. The
                running service keeps its current files until you stop and start
                it with the new certificate.
              </p>
            )}
            {action === "start" && (
              <label className="fd-check">
                <input type="checkbox" required />I verified the founder,
                matching peer authority and available ports. I understand the
                service needs an unencrypted private key in a restricted runtime
                folder for restarts.
              </label>
            )}
            {action === "restoreNodeCopy" && (
              <>
                <p>
                  Restore an unencrypted node home into a new private folder. No
                  node will start.
                </p>
                <label>
                  Type {view?.nodeCopies?.find((c) => c.id === secret)?.name} to
                  confirm
                  <input name="confirmation" required autoComplete="off" />
                </label>
                <label className="fd-check">
                  <input type="checkbox" required name="approved" />I retired
                  all other copies and verified that this signer never signed
                  after the backup.
                </label>
              </>
            )}
            {action === "restoreValidator" && (
              <>
                <p>
                  Write unencrypted files to a private folder on this computer.
                  Use them together on the original chain and resync separately.
                  Starting a second signer or using stale state can cause double
                  signing.
                </p>
                <label>
                  Type the consensus address{" "}
                  <code style={{ overflowWrap: "anywhere" }}>
                    {view?.recoveries?.find((r) => r.id === secret)?.address}
                  </code>
                  <input required name="confirmation" autoComplete="off" />
                </label>
                <label className="fd-check">
                  <input name="approved" type="checkbox" required />I retired
                  every other copy of this signer and verified it has never
                  signed beyond this backup.
                </label>
              </>
            )}
            {["generate", "store"].includes(action) && (
              <label>
                Secret name
                <input
                  name="name"
                  required
                  maxLength={63}
                  pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*"
                  placeholder="registry-token"
                />
              </label>
            )}
            {["generate", "store"].includes(action) && (
              <label>
                Used for (optional)
                <input
                  name="usage"
                  maxLength={160}
                  placeholder="Registry publishing on the build server"
                />
                <small>
                  Visible in the inventory. Keep secret values out of this note.
                </small>
              </label>
            )}
            {action === "store" && (
              <label>
                Service token
                <input
                  type="password"
                  required
                  name="value"
                  autoComplete="off"
                />
              </label>
            )}
            <label>
              Vault passphrase
              <input
                type="password"
                name="password"
                minLength={14}
                required
                autoComplete={exists ? "current-password" : "new-password"}
              />
            </label>
            {action === "rekey" && (
              <label>
                New passphrase
                <input
                  type="password"
                  required
                  minLength={14}
                  name="next"
                  autoComplete="new-password"
                />
              </label>
            )}
            {(!exists || action === "rekey") && (
              <label>
                Confirm passphrase
                <input
                  type="password"
                  required
                  name="confirm"
                  autoComplete="new-password"
                />
              </label>
            )}
            <div className="fd-actions">
              <button
                className={
                  ["removeInventory", "removeBackup"].includes(action)
                    ? "cleanup-submit"
                    : "primary"
                }
                disabled={busy}
              >
                {busy
                  ? action === "removeInventory"
                    ? "Removing selected credentials…"
                    : "Working…"
                  : labels[action]}
              </button>
              {exists && task && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => choose("")}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
