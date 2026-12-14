import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Archive } from "lucide-react";
import { request } from "./runtime";
import type { Network } from "./types";
import type { NodeInfo } from "./types";

type Props = {
  network: string;
  profile?: Network;
  node?: { name: string; id: string; running?: boolean };
  installation?: NodeInfo;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  refresh: () => Promise<unknown>;
};
export default function BackupButton({
  network,
  profile,
  node,
  installation,
  busy,
  onBusy,
  refresh,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const name = installation?.name ?? node?.name;
  const all = [...(profile?.validators ?? []), ...(profile?.nodes ?? [])];
  const group = !node || profile?.validators.some((v) => v.id === node.id);
  const pause =
    !!installation ||
    (group
      ? profile?.running || profile?.nodes?.some((n) => n.running)
      : node?.running);
  const label = name ? "Back up node" : "Back up network";
  const scope = name ?? profile?.label;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      fields = new FormData(form);
    form.reset();
    setError("");
    setSaving(true);
    onBusy(true);
    try {
      const result = await request<{ resumed: boolean; external: boolean }>(
        installation ? "/foundation/vault" : "/foundation/profiles/" + network,
        {
          method: "POST",
          body: JSON.stringify({
            action: installation
              ? "backupInstallation"
              : node
                ? "backupNode"
                : "backupNetwork",
            network,
            name,
            id: node?.id,
            ids: all.map((n) => n.id).sort(),
            digest: installation?.genesis ?? profile?.digest,
            approved: true,
            pause: fields.has("pause"),
            password: fields.get("password"),
          }),
        },
      );
      setMessage(
        "Encrypted backup verified in Vault." +
          (result.resumed
            ? " Previously running services were restarted."
            : " No services were started.") +
          (result.external
            ? " Keep the encrypted network-data folder alongside your Vault download."
            : ""),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
      onBusy(false);
      await refresh();
    }
  }
  return (
    <>
      <button
        className="fd-button"
        type="button"
        disabled={busy}
        aria-label={name ? label + " · " + name : label}
        onClick={() => {
          setMessage("");
          setError("");
          dialog.current?.showModal();
        }}
      >
        <Archive size={16} />
        {label}
      </button>
      <dialog
        ref={dialog}
        className="fd-backup"
        aria-label={label}
        onClose={() => dialog.current?.querySelector("form")?.reset()}
        onCancel={(e) => {
          if (saving) e.preventDefault();
        }}
      >
        <h2>
          {label} · {scope}
        </h2>
        {message ? (
          <>
            <p role="status">{message}</p>
            <Link
              className="fd-button"
              to={"/foundation/" + network + "/vault"}
            >
              Open Vault
            </Link>
          </>
        ) : (
          <form onSubmit={save}>
            <p>
              Save{" "}
              {name ? "this node’s home" : "all founder and joined node homes"}{" "}
              in Vault, including chain data, configuration, peer identity and
              file-based signing state. No files are removed. External signers
              need their own backup.
            </p>
            {pause && (
              <label className="fd-check">
                <input type="checkbox" name="pause" required />
                {installation
                  ? "If running, stop and restart this installation."
                  : group
                    ? "Pause this network and restart its running nodes after backup. Block production may stop during the copy."
                    : "Pause and restart this node. Its peers stay running."}
              </label>
            )}
            <label>
              Vault passphrase
              <input
                type="password"
                autoComplete="current-password"
                name="password"
                required
              />
            </label>
            {error && (
              <p role="alert" className="fd-note warn">
                {error}
              </p>
            )}
            <button
              type="submit"
              className="fd-button primary"
              disabled={saving}
            >
              {saving ? "Saving and verifying…" : "Save backup to Vault"}
            </button>
          </form>
        )}
        <button
          type="button"
          className="fd-button"
          disabled={saving}
          onClick={() => {
            dialog.current?.querySelector("form")?.reset();
            dialog.current?.close();
          }}
        >
          {message ? "Done" : "Cancel"}
        </button>
      </dialog>
    </>
  );
}
