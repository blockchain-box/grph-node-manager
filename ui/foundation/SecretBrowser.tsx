import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Search,
  ShieldCheck,
  Cloud,
  FileKey,
} from "lucide-react";
import { request } from "./runtime";
import "./secret-browser.css";

export type Entry = {
  target?: string;
  reason?: string;
  inUse?: boolean;
  id: string;
  group: string;
  label: string;
  usage: string;
};
type Item = Entry & { created?: string; manual?: boolean };

function SecretValue({ item }: { item: Item }) {
  const [prompt, setPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(20);
  const [copied, setCopied] = useState(false);
  const [raw, setRaw] = useState(false);
  const version = useRef(0);
  function hide() {
    version.current++;
    setValue("");
    setBusy(false);
    setPrompt(false);
    setError("");
    setCopied(false);
    setRaw(false);
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") hide();
    }
    window.addEventListener("blur", hide);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("keydown", escape);
    return () => {
      version.current++;
      window.removeEventListener("blur", hide);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  useEffect(() => {
    if (!value) return;
    const until = Date.now() + 20000;
    const timer = setInterval(
      () => setSeconds(Math.max(0, Math.ceil((until - Date.now()) / 1000))),
      250,
    );
    const end = setTimeout(hide, 20000);
    return () => {
      clearInterval(timer);
      clearTimeout(end);
    };
  }, [value]);
  async function retrieve(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = new FormData(form).get("password");
    form.reset();
    const current = ++version.current;
    setBusy(true);
    setError("");
    try {
      const data = await request<{ value: string }>("/foundation/vault", {
        method: "POST",
        body: JSON.stringify(
          item.manual
            ? { action: "reveal", name: item.label, password }
            : { action: "revealEntry", id: item.id, password },
        ),
      });
      if (current !== version.current) return;
      if (document.hidden || !document.hasFocus()) return hide();
      setSeconds(20);
      setValue(data.value);
      setPrompt(false);
    } catch (err) {
      if (current === version.current) setError((err as Error).message);
    } finally {
      if (current === version.current) setBusy(false);
    }
  }
  async function copy() {
    const current = version.current;
    try {
      await navigator.clipboard.writeText(value);
      if (version.current === current) setCopied(true);
    } catch {
      if (version.current === current)
        setError(
          "Clipboard unavailable. Select the value to copy it manually.",
        );
    }
  }
  const fields = jsonFields(value);
  return (
    <section className="secret-value">
      <div className="fd-heading">
        <strong>Secret value</strong>
        {value && <small>Hides in {seconds}s</small>}
      </div>
      {value ? (
        <>
          {fields && (
            <div className="fd-actions">
              {["Key/value", "Plaintext"].map((label, i) => (
                <button
                  key={label}
                  aria-pressed={raw === !!i}
                  onClick={() => setRaw(!!i)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {fields && !raw ? (
            <dl className="vault-reveal">
              {fields.map(([name, v]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{typeof v === "string" ? v : JSON.stringify(v)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <pre className="vault-reveal">{value}</pre>
          )}
          <div className="fd-actions">
            <button onClick={hide}>
              <EyeOff />
              Hide now
            </button>
            <button onClick={copy}>
              <Copy />
              {copied ? "Copied" : "Copy value"}
            </button>
          </div>
          <small>
            {copied
              ? "The clipboard keeps the value after it hides."
              : "Switching windows hides the value."}
          </small>
        </>
      ) : prompt ? (
        <form onSubmit={retrieve} autoComplete="off">
          <label>
            Vault passphrase
            <input
              autoFocus
              type="password"
              name="password"
              required
              minLength={14}
              autoComplete="current-password"
            />
          </label>
          <small>
            Only this value will appear. It hides after 20 seconds or when you
            leave this window.
          </small>
          <div className="fd-actions">
            <button className="primary" disabled={busy}>
              {busy ? "Retrieving…" : "Show for 20 seconds"}
            </button>
            <button type="button" onClick={hide}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="secret-mask">
          <span aria-label="Hidden">••••••••••••</span>
          <button className="primary" onClick={() => setPrompt(true)}>
            <Eye />
            Retrieve secret value
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="fd-note warn">
          {error}
        </p>
      )}
    </section>
  );
}

function jsonFields(value: string) {
  if (!value.trimStart().startsWith("{")) return;
  try {
    const fields = Object.entries(JSON.parse(value));
    if (fields.length) return fields;
  } catch {
    /* Plaintext token */
  }
}

export default function SecretBrowser({
  entries,
  secrets,
  remove,
}: {
  remove: (target?: string) => void;
  entries: Entry[];
  secrets: { name: string; created: string; usage?: string }[];
}) {
  const [query, search] = useState("");
  const [group, filter] = useState("");
  const [id, select] = useState("");
  const items: Item[] = [
    ...entries,
    ...secrets.map((s) => ({
      manual: true,
      target: "service:" + s.name,
      id: "service:" + s.name,
      group: "Service secrets",
      label: s.name,
      usage: s.usage || "Manual use. No automatic node assignment.",
      created: s.created,
    })),
  ];
  const kept = items.filter((i) => !i.target);
  const used = kept.filter((i) => i.inUse).length;
  const groups = Array.from(new Set(items.map((i) => i.group)));
  const matches = items.filter(
    (i) =>
      (!group || group === i.group) &&
      [i.label, i.group, i.usage]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const selected = matches.find((i) => i.id === id) ?? matches[0];
  if (!items.length)
    return (
      <p>
        No credentials saved yet. Generate a secret, save an existing token or
        add a cloud connection.
      </p>
    );
  return (
    <>
      {kept.length > 0 && (
        <details className="vault-protection">
          <summary>
            {used} in use · {kept.length - used} protected · Why are these kept?
          </summary>
          {Array.from(new Set(kept.map((i) => i.group))).map((g) => {
            const rows = kept.filter((i) => i.group === g);
            return (
              <div key={g}>
                <strong>{g}</strong>
                {Array.from(new Set(rows.map((i) => i.reason))).map(
                  (reason) => (
                    <div key={reason}>
                      <p>
                        {rows
                          .filter((i) => i.reason === reason)
                          .map((i) => i.label)
                          .join(", ")}
                      </p>
                      <small>
                        {reason || "Reserved by the network or registry."}
                      </small>
                    </div>
                  ),
                )}
              </div>
            );
          })}
        </details>
      )}
      <div className="secret-filters">
        <label>
          <Search />
          <input
            type="search"
            aria-label="Search secrets"
            placeholder="Search by name, group or usage"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              select("");
            }}
          />
        </label>
        <select
          aria-label="Filter by group"
          value={group}
          onChange={(e) => {
            filter(e.target.value);
            select("");
          }}
        >
          <option value="">All groups</option>
          {groups.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
      </div>
      <div className="cleanup-actions">
        <small>
          {items.filter((i) => i.target).length} of {items.length} entries
          available for review
        </small>
        <button
          disabled={!items.some((i) => i.target)}
          onClick={() => remove()}
        >
          Remove all unused…
        </button>
      </div>
      {selected ? (
        <div className="secret-layout">
          <div className="secret-list" aria-label="Secrets">
            {matches.map((item) => {
              const Icon = item.manual
                ? KeyRound
                : /^(aws|hetzner|gcp) ·/.test(item.group)
                  ? Cloud
                  : item.label.endsWith("certificate")
                    ? ShieldCheck
                    : FileKey;
              return (
                <button
                  key={item.id}
                  aria-pressed={item === selected}
                  onClick={() => select(item.id)}
                >
                  <Icon />
                  <span>
                    {item.label}
                    <small>{item.group}</small>
                    {!item.target && (
                      <small>{item.inUse ? "In use" : "Protected"}</small>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <article className="secret-detail">
            <small>{selected.group}</small>
            <h2>{selected.label}</h2>
            <dl>
              <dt>Used for</dt>
              <dd>{selected.usage}</dd>
              {selected.created && (
                <>
                  <dt>Saved</dt>
                  <dd>{new Date(selected.created).toLocaleString()}</dd>
                </>
              )}
            </dl>
            <SecretValue
              key={JSON.stringify([selected.id, query, group])}
              item={selected}
            />
            <div className="cleanup-actions">
              {selected.target ? (
                <>
                  <small>
                    {selected.manual
                      ? "Check any external use before removal."
                      : items.filter((i) => i.target === selected.target)
                            .length > 1
                        ? "Linked values are removed together."
                        : "No active reference found."}
                  </small>
                  <button onClick={() => remove(selected.target)}>
                    Remove item…
                  </button>
                </>
              ) : (
                <small>
                  {selected.reason ||
                    "Protected by the network or registry. Remove the associated node or network before cleaning up its credentials."}
                </small>
              )}
            </div>
          </article>
        </div>
      ) : (
        <p>
          No matching credentials.{" "}
          <button
            onClick={() => {
              search("");
              filter("");
            }}
          >
            Clear filters
          </button>
        </p>
      )}
    </>
  );
}
