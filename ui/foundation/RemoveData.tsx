import { useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { request } from "./runtime";
import type { Network } from "./types";
import type { Member } from "./types";
import type { NodeInfo } from "./types";
import { hostLabel } from "./RunLocation";

type Props = {
  onRemoved: (scope: string) => void;
  network: string;
  profile?: Network;
  member?: Member;
  installation?: NodeInfo;
  vault?: boolean;
  busy: boolean;
  onBusy: (v: boolean) => void;
  refresh: () => Promise<unknown>;
};
export default function RemoveData({
  onRemoved,
  network,
  profile,
  member,
  installation,
  vault = true,
  busy,
  onBusy,
  refresh,
}: Props) {
  const [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  const item = member ?? installation;
  const nodes = member ? [member] : (profile?.nodes ?? []);
  const all = [...(member ? [] : (profile?.validators ?? [])), ...nodes];
  const blocked = member
    ? member.running
    : profile?.running || nodes.some((n) => n.running);
  const scope = network + (item ? "/" + item.name : "");
  const initialMode = !vault ? "none" : item ? "keys" : "full";
  const [mode, setMode] = useState(initialMode);
  const phrase = "DELETE " + scope + (mode === "none" ? " WITHOUT BACKUP" : "");
  const label = installation
    ? "Remove installation"
    : member
      ? "Remove node"
      : "Remove network";
  const targets = member
    ? [member]
    : [
        ...(profile?.validators ?? []).map((v) => ({
          ...v,
          remote: profile?.remote,
        })),
        ...nodes,
      ];
  async function remove(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      fields = new FormData(form);
    if (blocked || busy || fields.get("confirmation") !== phrase)
      return setError("Enter the exact confirmation shown above.");
    setWorking(true);
    onBusy(true);
    setError("");
    form.reset();
    try {
      await request(
        installation ? "/foundation/vault" : "/foundation/profiles/" + network,
        {
          method: "POST",
          body: JSON.stringify({
            network,
            backupMode: mode,
            action: installation
              ? "removeInstallation"
              : member
                ? "removeNode"
                : "removeNetwork",
            name: item?.name,
            id: member?.id,
            ids: all.map((n) => n.id).sort(),
            digest: installation?.genesis ?? profile?.digest,
            confirmation: fields.get("confirmation"),
            password: fields.get("password"),
            approved: fields.has("approved"),
            externalBackup: fields.has("externalBackup"),
            validatorExit: fields.has("validatorExit"),
          }),
        },
      );
      setOpen(false);
      await refresh();
      onRemoved(scope);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      onBusy(false);
      setWorking(false);
    }
  }
  return (
    <div className="remove-data">
      {!open ? (
        <button
          type="button"
          className="remove-toggle"
          disabled={busy}
          onClick={() => {
            setMode(initialMode);
            setOpen(true);
            setError("");
          }}
        >
          <Trash2 />
          {label}
          {member ? " · " + member.name : ""}
        </button>
      ) : (
        <div className="remove-review">
          <h3>
            {label} · {scope}
          </h3>
          {blocked ? (
            <p>
              {member
                ? "Stop this node first."
                : "Stop the network in Manage network first. All joined nodes must also be stopped."}
            </p>
          ) : (
            <>
              <p>
                {installation
                  ? "This deletes only this separate registry installation."
                  : member
                    ? "This deletes this node’s files. Other nodes keep running."
                    : "This deletes this profile’s genesis, founder and joined node folders, and its private software copies. Other profiles and registry installations stay in place."}
              </p>
              {!!targets.length && (
                <ul>
                  {targets.map((v) => (
                    <li key={v.id}>
                      {v.name} · {hostLabel(v.remote)}
                    </li>
                  ))}
                </ul>
              )}
              <label>
                Backup before removal
                <select
                  value={mode}
                  disabled={busy}
                  onChange={(e) => {
                    setMode(e.target.value);
                    setError("");
                  }}
                >
                  {!item && vault && (
                    <option value="full">
                      Full network backup (recommended)
                    </option>
                  )}
                  {vault && (
                    <option value="keys">
                      Keys and signing state only{item ? " (recommended)" : ""}
                    </option>
                  )}
                  <option value="none">No new backup</option>
                </select>
              </label>
              {mode === "none" ? (
                <p className="fd-note warn">
                  Chain data and file-based signing keys will be deleted without
                  a new recovery copy. Older backups may be unsafe to use if
                  this validator has signed since then.
                </p>
              ) : (
                <p>
                  {mode === "full"
                    ? "Save the original ledger, node configuration and signing files in Vault. Restore later only if you choose."
                    : "Save file-based consensus keys, last signing state, peer keys and genesis in Vault. This cannot recover a lost blockchain."}
                </p>
              )}
              <p>
                Existing Vault credentials, backups, shared releases and servers
                are kept.
              </p>
              <form key={mode} onSubmit={remove}>
                {mode !== "none" &&
                  (installation?.externalSigner ||
                    (network === "main" && !item)) && (
                    <label className="fd-check">
                      <input type="checkbox" name="externalBackup" required />I
                      verified a separate backup of every external signer’s key
                      and signing history. Foundation cannot read these files.
                    </label>
                  )}
                {installation?.role === "validator" && (
                  <label className="fd-check">
                    <input name="validatorExit" type="checkbox" required />I
                    have completed any required validator exit.
                  </label>
                )}
                <label className="fd-check">
                  <input name="approved" type="checkbox" required />I understand
                  that the selected live files will be deleted.
                </label>
                <label>
                  Type {phrase}
                  <input name="confirmation" autoComplete="off" required />
                </label>
                {vault && (
                  <label>
                    Vault passphrase
                    <input
                      type="password"
                      autoComplete="current-password"
                      name="password"
                      required
                    />
                  </label>
                )}
                <button type="submit" className="remove-submit" disabled={busy}>
                  {working ? "Removing…" : "Permanently remove"}
                </button>
              </form>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button type="button" disabled={busy} onClick={() => setOpen(false)}>
            Cancel removal
          </button>
        </div>
      )}
    </div>
  );
}
