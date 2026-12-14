import { useState, type FormEvent } from "react";
import { request } from "./runtime";
import type { Network } from "./types";

type Copy = {
  id: string;
  digest: string;
  created: string;
  version: string;
  founders: string[];
  members: number;
  external: boolean;
  remote: boolean;
};
export default function RestoreNetwork({
  backLabel = "Back to Vault",
  network,
  path,
  data,
  done,
  cancel,
}: {
  backLabel?: string;
  network: string;
  path: string;
  data: Network;
  done: (data: Network) => void;
  cancel: () => void;
}) {
  const [copies, setCopies] = useState<Copy[]>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const copy = copies?.find((c) => c.id === selected);
  const phrase = "RESTORE " + network;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      fields = new FormData(form);
    const password = fields.get("password");
    form.reset();
    setBusy(true);
    setError("");
    try {
      if (!copy) {
        const list = await request<Copy[]>("/foundation/vault", {
          method: "POST",
          body: JSON.stringify({ action: "networkChoices", network, password }),
        });
        setCopies(list);
        setSelected(list[0]?.id ?? "");
      } else {
        const result = await request<Network>(path, {
          method: "POST",
          body: JSON.stringify({
            action: "restoreNetwork",
            password,
            id: copy.id,
            digest: copy.digest,
            approved: fields.has("approved"),
            externalBackup: fields.has("externalBackup"),
            confirmation: fields.get("confirmation"),
          }),
        });
        done(result);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fd-grid">
      <section className="fd-box">
        <h2>Restore {data.label} from Vault</h2>
        <p>
          Resume the saved chain with its original genesis, block history,
          validators and joined nodes. No live peer is needed.
        </p>
        {copies?.length === 0 && (
          <p role="status">
            No unused full backup is available for this profile. Older key-only
            backups cannot recover the ledger.
          </p>
        )}
        {!!copies?.length && (
          <label>
            Network backup
            <select
              disabled={busy}
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setError("");
              }}
            >
              {copies.map((c) => (
                <option key={c.id} value={c.id}>
                  {new Date(c.created).toLocaleString()} · {c.founders.length}{" "}
                  founders · {c.digest.slice(0, 12)}
                </option>
              ))}
            </select>
          </label>
        )}
        <form onSubmit={submit} key={selected}>
          {copy && (
            <>
              <p>
                Restore to this computer with GRPH v{copy.version}.{" "}
                {copy.remote
                  ? "This includes homes previously on cloud servers. No server will be created or started."
                  : ""}
              </p>
              <label className="fd-check">
                <input required type="checkbox" name="approved" />I verified
                this is the latest backup and no validator has signed since it
                was saved. All other signers and automatic restarts are
                disabled. Running two copies can cause double signing.
              </label>
              {network === "main" && (
                <label className="fd-check">
                  <input required type="checkbox" name="externalBackup" />I have
                  the original external signers and their latest signing
                  history. I will reconnect them before launch.
                </label>
              )}
              <label>
                Type {phrase}
                <input
                  name="confirmation"
                  autoComplete="off"
                  required
                  pattern={phrase}
                />
              </label>
            </>
          )}
          <label>
            Vault passphrase
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
            />
          </label>
          {error && (
            <p role="alert" className="fd-note warn">
              {error}
            </p>
          )}
          <button disabled={busy} className="fd-button primary">
            {busy
              ? "Checking Vault…"
              : copy
                ? "Restore stopped network"
                : "Find network backups"}
          </button>
          <button
            type="button"
            className="fd-button"
            disabled={busy}
            onClick={cancel}
          >
            {backLabel}
          </button>
        </form>
      </section>
      <section className="fd-box">
        <h2>Recovery details</h2>
        <p>{data.chain}</p>
        {copy && (
          <>
            <p>Founders · {copy.founders.join(", ")}</p>
            <p>Joined nodes · {copy.members}</p>
            <small>Genesis SHA-256</small>
            <code style={{ overflowWrap: "anywhere" }}>{copy.digest}</code>
            {copy.external && (
              <p>
                This archive also requires the encrypted network-data folder
                alongside vault.enc.
              </p>
            )}
          </>
        )}
        <p>
          Foundation verifies the archive and signed release. All nodes stay
          stopped until you review the profile and launch the network. Start
          joined nodes from Nodes.
        </p>
      </section>
    </div>
  );
}
