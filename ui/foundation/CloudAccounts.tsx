import { useEffect, useState, type FormEvent } from "react";
import { Cloud } from "lucide-react";
import { request } from "./runtime";

export const providers = {
  hetzner: "Hetzner Cloud",
  aws: "AWS EC2",
  gcp: "Google Cloud",
};
type Provider = keyof typeof providers;
export type Account = {
  id: string;
  name: string;
  provider: Provider;
  user: string;
  port: number;
  project?: string;
  region?: string;
  keyType?: string;
  generated?: boolean;
  publicKey?: string;
  fingerprint: string;
  pinned: boolean;
};
export function accounts<T>(
  action: string,
  password: string,
  fields: Record<string, unknown> = {},
) {
  return request<T>("/foundation/vault", {
    method: "POST",
    body: JSON.stringify({ ...fields, password, action }),
  });
}
type KeyChoice = {
  id: string;
  label: string;
  available: boolean;
  hybrid: boolean;
};
export function keyLabel(c: Account) {
  const wire = c.publicKey?.split(" ")[0];
  if (wire?.startsWith("ssh-mldsa44-ed25519"))
    return "ML-DSA-44 + Ed25519 · hybrid";
  if (c.keyType === "rsa4096") return "RSA 4096";
  if (wire === "ecdsa-sha2-nistp384") return "ECDSA P-384";
  if (wire === "ssh-ed25519" || (!wire && c.generated)) return "Ed25519";
  return wire || "SSH";
}
export default function CloudAccounts({ onChange }: { onChange?: () => void }) {
  const [keyType, setKeyType] = useState("ed25519");
  const [options, setOptions] = useState<KeyChoice[]>([]);
  const generate = keyType !== "import";
  const algorithm = options.find((x) => x.id === keyType);
  useEffect(() => {
    let active = true;
    accounts<KeyChoice[]>("cloudKeyOptions", "")
      .then((rows) => {
        if (active) setOptions(rows);
      })
      .catch(() => {
        if (active)
          setError(
            "Unable to check SSH support. Reopen the current console or import a key.",
          );
      });
    return () => {
      active = false;
    };
  }, []);
  const [items, setItems] = useState<Account[]>();
  const [mode, setMode] = useState("list");
  const [provider, setProvider] = useState<Provider>("hetzner");
  const [selected, setSelected] = useState<Account>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  function choose(mode: string, c?: Account) {
    setKeyType(c ? "import" : "ed25519");
    setMode(mode);
    setSelected(c);
    setProvider(c?.provider ?? "hetzner");
    setError("");
    setNote("");
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const val = (name: string) => String(data.get(name) ?? "");
    async function file(name: string) {
      const f = data.get(name);
      if (!(f instanceof File) || !f.size) return undefined;
      if (f.size > 65536)
        throw Error("Choose a key or host file smaller than 64 KB.");
      return f.text();
    }
    setBusy(true);
    setError("");
    setNote("");
    try {
      const fields =
        mode === "edit"
          ? {
              id: selected?.id,
              name: val("name"),
              provider,
              user: val("user"),
              port: Number(val("port")),
              region: val("region"),
              project: val("project"),
              token: val("token"),
              access: val("access"),
              secret: val("secret"),
              session: val("session"),
              generateKey: generate,
              keyType: generate ? keyType : undefined,
              key: await file("key"),
              pins: await file("pins"),
              service: await file("service"),
            }
          : { id: selected?.id };
      const rows = await accounts<Account[]>(
        mode === "edit"
          ? "cloudSave"
          : mode === "remove"
            ? "cloudRemove"
            : "cloudList",
        val("password"),
        fields,
      );
      form.reset();
      setItems(rows);
      if (mode !== "list") onChange?.();
      choose("list");
      if (mode !== "list")
        setNote(
          mode === "edit"
            ? "Connection saved. Choose Cloud VM in Add node. Back up your vault again."
            : "Connection removed from this vault.",
        );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="fd-box fd-cloud">
      <div className="fd-heading">
        <h2>
          <Cloud />
          Cloud connections
        </h2>
      </div>
      <p>
        Save a read-only provider account and its SSH key once. You can then
        select an existing server on any network.
      </p>
      {mode === "list" && (
        <>
          {items?.map((c) => (
            <div key={c.id} className="fd-cloud-item">
              <strong>{c.name}</strong> · {providers[c.provider]}{" "}
              {c.project || c.region}
              <p>
                {c.user} · port {c.port} ·{" "}
                {c.pinned ? "Saved host keys" : "System known_hosts"}
              </p>
              <strong>{keyLabel(c)}</strong>
              <br />
              <small>{c.fingerprint}</small>
              {c.publicKey && (
                <details open={c.generated}>
                  <summary>
                    {c.generated
                      ? "Generated SSH public key"
                      : "SSH public key"}
                  </summary>
                  <p>
                    Authorize this public key for {c.user} on each selected
                    server. Use the provider console or an existing SSH login
                    during setup or join.
                  </p>
                  <code
                    style={{
                      display: "block",
                      whiteSpace: "normal",
                      overflowWrap: "anywhere",
                    }}
                  >
                    {c.publicKey}
                  </code>
                  <div className="fd-actions">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(c.publicKey!);
                          setNote("Public key copied.");
                        } catch {
                          setError(
                            "Select the public key above and copy it manually.",
                          );
                        }
                      }}
                    >
                      Copy public key
                    </button>
                    <a
                      className="fd-button"
                      download={"grph-" + c.id + ".pub"}
                      href={
                        "data:text/plain;charset=utf-8," +
                        encodeURIComponent(c.publicKey + "\n")
                      }
                    >
                      Download .pub
                    </a>
                  </div>
                </details>
              )}
              <div className="fd-actions">
                <button disabled={busy} onClick={() => choose("edit", c)}>
                  Update
                </button>
                <button disabled={busy} onClick={() => choose("remove", c)}>
                  Remove
                </button>
              </div>
            </div>
          ))}
          {items?.length === 0 && <p>No connections saved yet.</p>}
          <button
            className="fd-button primary"
            disabled={busy}
            onClick={() => choose("edit")}
          >
            Add cloud connection
          </button>
        </>
      )}
      {note && <p role="status">{note}</p>}
      <form key={mode} onSubmit={submit} autoComplete="off">
        {mode === "edit" && (
          <>
            <label>
              Connection name
              <input
                required
                name="name"
                maxLength={60}
                placeholder="Team servers"
                defaultValue={selected?.name}
              />
            </label>
            <label>
              Provider
              <select
                disabled={!!selected}
                value={provider}
                onChange={(e) => setProvider(e.target.value as Provider)}
              >
                {Object.entries(providers).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {selected && (
              <p>
                Leave secret fields and files blank to keep them. Rotating a key
                affects every node using this connection. SSH login defaults
                apply to new installations.
              </p>
            )}
            {provider === "hetzner" ? (
              <label>
                Read-only project API token
                <input type="password" name="token" required={!selected} />
              </label>
            ) : provider === "aws" ? (
              <>
                <p>
                  Install AWS CLI on this computer. Allow ec2:DescribeInstances.
                  Replace the access key and secret together, including the
                  session token for temporary credentials.
                </p>
                <label>
                  AWS region
                  <input
                    required
                    name="region"
                    defaultValue={selected?.region}
                    placeholder="eu-central-1"
                  />
                </label>
                <label>
                  Access key ID
                  <input required={!selected} name="access" type="password" />
                </label>
                <label>
                  Secret access key
                  <input required={!selected} name="secret" type="password" />
                </label>
                <label>
                  Session token (optional)
                  <input name="session" type="password" />
                </label>
              </>
            ) : (
              <>
                <p>
                  Install gcloud on this computer. Use a service account with
                  permission to list Compute Engine instances.
                </p>
                <label>
                  Project ID
                  <input
                    required
                    name="project"
                    defaultValue={selected?.project}
                  />
                </label>
                <label>
                  Service account JSON
                  <input required={!selected} type="file" name="service" />
                </label>
              </>
            )}
            <div className="fd-ssh-fields">
              <label>
                SSH user
                <input
                  required
                  name="user"
                  defaultValue={selected?.user || "grph"}
                />
              </label>
              <label>
                SSH port
                <input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  name="port"
                  defaultValue={selected?.port || 22}
                />
              </label>
            </div>
            {!selected && (
              <label>
                SSH key
                <select
                  value={keyType}
                  onChange={(e) => setKeyType(e.target.value)}
                >
                  {!options.length && (
                    <option value="ed25519" disabled>
                      Checking SSH support…
                    </option>
                  )}
                  {options.map((o) => (
                    <option key={o.id} value={o.id} disabled={!o.available}>
                      {o.label}
                      {!o.available ? " · unavailable on this controller" : ""}
                    </option>
                  ))}
                  <option value="import">Import an existing key</option>
                </select>
              </label>
            )}
            {algorithm?.hybrid && (
              <div className="fd-note">
                <strong>Requires matching OpenSSH support</strong>
                <p>
                  Both sides must accept the same ML-DSA-44 + Ed25519 key
                  format. Vault requires hybrid key exchange for these
                  connections and stops if the server cannot negotiate it. Keep
                  an existing login until the new key works.
                </p>
              </div>
            )}
            {keyType === "ed25519" && (
              <small>Ed25519 is the default for broad compatibility.</small>
            )}
            {generate ? (
              <p>
                When you save, Vault creates a dedicated key for this
                connection. The private key stays encrypted in Vault. Use the
                public key to grant access to existing servers.
              </p>
            ) : (
              <>
                <p>
                  Choose an SSH key without a file passphrase. Its public key
                  must already be authorized on your servers. Keep validator
                  signing keys separate.
                </p>
                <label>
                  SSH private key
                  <input name="key" type="file" required={!selected} />
                </label>
              </>
            )}
            <label>
              Verified known_hosts file (optional)
              <input name="pins" type="file" />
            </label>
            <small>
              Verify server host keys independently. By default the controller
              checks your system’s known_hosts.
            </small>
          </>
        )}
        {mode === "remove" && (
          <p>
            Remove {selected?.name} and its SSH key from this vault? The
            provider account and servers will remain unchanged.
          </p>
        )}
        <label>
          Vault passphrase
          <input
            type="password"
            required
            name="password"
            autoComplete="new-password"
          />
        </label>
        {error && (
          <div role="alert" className="fd-note warn">
            {error}
          </div>
        )}
        <div className="fd-actions">
          <button
            className="fd-button"
            disabled={
              busy || (mode === "edit" && generate && !algorithm?.available)
            }
          >
            {busy
              ? "Working…"
              : mode === "list"
                ? "View connections"
                : mode === "remove"
                  ? "Confirm removal"
                  : "Save connection"}
          </button>
          {mode !== "list" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => choose("list")}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
