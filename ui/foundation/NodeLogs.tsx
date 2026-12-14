import { useEffect, useRef, useState } from "react";
import { ScrollText } from "lucide-react";
import { request } from "./runtime";

type LogSettings = { enabled: boolean; weeks: number };
type Snapshot = {
  text: string;
  dates?: string[];
  logDate?: string;
} & Partial<LogSettings>;

export default function NodeLogs({
  network,
  name,
  id,
  digest,
  locked,
  busy,
}: {
  network: string;
  name: string;
  id?: string;
  digest?: string;
  locked?: boolean;
  busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const [snapshot, show] = useState<Snapshot>();
  const [loading, pending] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [snapshot]);

  async function load(logging?: LogSettings, logDate?: string) {
    if (locked && !password.current?.reportValidity()) return;
    pending(true);
    fail("");
    try {
      const result = await request<Snapshot & { stdout?: string }>(
        id ? "/foundation/profiles/" + network : "/node-manager",
        {
          method: "POST",
          body: JSON.stringify(
            id
              ? {
                  action: "nodeLogs",
                  name,
                  id,
                  digest,
                  logging,
                  logDate,
                  password: password.current?.value,
                }
              : { action: "logs", name, network, target: { type: "home" } },
          ),
        },
      );
      if (dialog.current?.open)
        show(id ? result : { text: result.stdout ?? "" });
    } catch (e) {
      if (dialog.current?.open) fail((e as Error).message);
    } finally {
      pending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="fd-button"
        disabled={busy || loading}
        onClick={() => {
          dialog.current?.showModal();
          if (!locked) void load();
        }}
      >
        <ScrollText /> View logs
      </button>
      <dialog
        ref={dialog}
        className="fd-backup fd-logs"
        aria-label={name + " logs"}
        onClose={() => {
          if (password.current) password.current.value = "";
          show(undefined);
          fail("");
        }}
      >
        <div className="fd-heading">
          <h2>{name} · Node logs</h2>
          <button type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
        {locked && (
          <label>
            Vault passphrase for SSH access
            <input ref={password} type="password" autoComplete="off" required />
          </label>
        )}
        <div className="fd-actions">
          {id && snapshot && (
            <>
              {!!snapshot.dates?.length && (
                <label>
                  UTC date
                  <select
                    value={snapshot.logDate}
                    disabled={loading}
                    onChange={(e) => void load(undefined, e.target.value)}
                  >
                    {snapshot.dates.map((date) => (
                      <option key={date}>{date}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={snapshot.enabled}
                  disabled={loading}
                  onChange={(e) =>
                    void load({
                      enabled: e.target.checked,
                      weeks: snapshot.weeks!,
                    })
                  }
                />
                Capture logs
              </label>
              <label>
                Keep logs for{" "}
                <select
                  value={snapshot.weeks}
                  disabled={loading}
                  onChange={(e) =>
                    void load({
                      enabled: snapshot.enabled!,
                      weeks: Number(e.target.value),
                    })
                  }
                >
                  {[1, 2, 4, 8].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? "week" : "weeks"}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void load(undefined, snapshot?.logDate)}
          >
            {loading ? "Loading…" : snapshot ? "Refresh" : "Load logs"}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {snapshot && (
          <>
            <small>
              {!id
                ? "Logging and retention are managed by the system service."
                : snapshot.enabled
                  ? "Last 64 KiB of the selected log · Shortening retention deletes older logs."
                  : "Capture is off. Saved logs remain until they expire."}
            </small>
            <pre ref={output} tabIndex={0}>
              {snapshot.text || "No log entries yet."}
            </pre>
          </>
        )}
      </dialog>
    </>
  );
}
