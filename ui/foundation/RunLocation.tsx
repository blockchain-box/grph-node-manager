import { keyLabel, accounts, providers, type Account } from "./CloudAccounts";
import { Link } from "react-router-dom";
import { useState, useRef } from "react";
import { Cloud, Monitor, Check } from "lucide-react";
import { request } from "./runtime";
import type { Host } from "./types";
export type { Host } from "./types";

type SSHReview = {
  arch: string;
  reason: "authorization" | "exchange" | "key";
  plan: string;
};
export function hostLabel(target?: Host) {
  return target
    ? target.user +
        "@" +
        target.host +
        (target.port === 22 ? "" : " · port " + target.port)
    : "This computer";
}
export function useLocationChoice() {
  const [target, set] = useState<Host>();
  const [checked, verify] = useState("");
  function change(value?: Host) {
    verify("");
    set(value);
  }
  return { target, change, checked, verify };
}
export default function RunLocation({
  network,
  choice,
  founders = false,
  disabled = false,
}: {
  network: string;
  choice: ReturnType<typeof useLocationChoice>;
  founders?: boolean;
  disabled?: boolean;
}) {
  const { target, checked, verify } = choice;
  const [missing, setMissing] = useState<string[]>([]);
  const [review, setReview] = useState<SSHReview>();
  const [needsLogin, setNeedsLogin] = useState(false);
  const [privateSSH, setPrivateSSH] = useState(false);
  const [bootstrap, setBootstrap] = useState("");
  const [progress, setProgress] = useState("");
  function change(host?: Host) {
    setError("");
    setMissing([]);
    setBootstrap("");
    setNeedsLogin(false);
    setReview(undefined);
    setPrivateSSH(false);
    choice.change(host);
  }
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pass = useRef<HTMLInputElement>(null);
  const [connections, setConnections] = useState<Account[]>([]);
  const [rows, setRows] =
    useState<{ id: string; name: string; zone?: string; ips: string[] }[]>();
  const current = connections.find((c) => c.id === target?.connection);
  const hybrid = current?.publicKey?.startsWith("ssh-mldsa44-ed25519 ");
  const empty = { host: "", user: "grph", port: 22 };
  async function load(id?: string) {
    const password = pass.current?.value || "";
    setBusy(true);
    setError("");
    setRows(undefined);
    change(empty);
    try {
      const items = await accounts<Account[]>("cloudList", password);
      setConnections(items);
      if (items.length > 1 && !id) return;
      const c = id ? items.find((a) => a.id === id) : items[0];
      if (!c) throw Error("Add a cloud connection in Vault first.");
      change({ connection: c.id, user: c.user, port: c.port, host: "" });
      const servers = await accounts<
        { id: string; name: string; zone?: string; ips: string[] }[]
      >("cloudServers", password, { id: c.id });
      setRows(servers);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusy(false);
    }
  }
  async function check(action = "checkHost", destination = target) {
    if (action === "checkHost") {
      setReview(undefined);
      setNeedsLogin(false);
      setPrivateSSH(false);
    }

    setProgress(
      action === "probeSSH"
        ? "Checking the original login and OpenSSH support…"
        : action === "installSSH"
          ? "Installing OpenSSH and testing both logins…"
          : action === "prepareHost"
            ? "Installing software and verifying the server…"
            : action === "authorizeKey"
              ? "Authorizing and testing the new key…"
              : "Checking SSH and software…",
    );
    setError("");
    verify("");
    setMissing([]);
    setBusy(true);
    try {
      const info = await request<{
        platform: string;
        missing?: string[];
        sshReview?: SSHReview;
        privateSSH?: boolean;
      }>("/foundation/profiles/" + network, {
        method: "POST",
        body: JSON.stringify({
          action,
          approved: action !== "checkHost",
          missing: action === "prepareHost" ? missing : undefined,
          bootstrapFile: ["probeSSH", "installSSH", "authorizeKey"].includes(
            action,
          )
            ? bootstrap.trim() || undefined
            : undefined,
          fingerprint: current?.fingerprint,
          target: destination,
          plan: action === "installSSH" ? review?.plan : undefined,
          password: destination?.connection ? pass.current?.value : undefined,
        }),
      });
      if (info.sshReview) {
        setReview(info.sshReview);
        return;
      }
      setPrivateSSH(!!info.privateSSH);
      setNeedsLogin(false);
      setReview(undefined);
      if (info.missing) setMissing(info.missing);
      else verify(info.platform);
    } catch (e) {
      if (
        action === "checkHost" &&
        !(e as Error).message.startsWith("Private OpenSSH check failed") &&
        /SSH authentication failed|no common post-quantum/.test(
          (e as Error).message,
        )
      )
        setNeedsLogin(true);
      if (action === "installSSH") setReview(undefined);

      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusy(false);
    }
  }
  return (
    <fieldset className="fd-location" disabled={disabled || busy}>
      <legend>Run {founders ? "founding validators" : "this node"} on</legend>
      <div className="fd-locations">
        <button
          type="button"
          aria-pressed={!target}
          onClick={() => {
            setError("");
            change();
          }}
        >
          <Monitor />
          This computer
        </button>
        <button
          type="button"
          aria-pressed={!!target}
          onClick={() => {
            if (!target) change({ host: "", user: "grph", port: 22 });
          }}
        >
          <Cloud />
          Cloud VM
        </button>
      </div>
      {target && (
        <>
          <p>
            Use an existing Linux server over SSH.{" "}
            {founders
              ? "All founders in this profile will run on this one server. Their consensus keys stay there."
              : "This node gets its own workspace on the server."}{" "}
            Keep this console server running for the private tunnel.
          </p>
          <label>
            Connection method
            <select
              value={target.manual ? "manual" : "vault"}
              onChange={(e) => {
                setError("");
                setConnections([]);
                setRows(undefined);
                change({ ...empty, manual: e.target.value === "manual" });
              }}
            >
              <option value="vault">Select a server from Vault</option>
              <option value="manual">Manual SSH</option>
            </select>
          </label>
          {!target.manual ? (
            <>
              <p>
                First time?{" "}
                <Link to={"/foundation/" + network + "/vault"}>
                  Add a connection in Vault
                </Link>
                . Only running servers with IP addresses appear here.
              </p>
              <label>
                Unlock cloud connections
                <input
                  type="password"
                  ref={pass}
                  name={founders ? undefined : "password"}
                  required
                  autoComplete="new-password"
                  placeholder="Vault passphrase"
                  onChange={() => {
                    setConnections([]);
                    setRows(undefined);
                    change(empty);
                    setError("");
                  }}
                />
              </label>
              <button
                type="button"
                className="fd-button"
                onClick={() => void load(target.connection)}
              >
                {busy
                  ? "Working…"
                  : current
                    ? "Refresh servers"
                    : "Load connections"}
              </button>
              {connections.length > 0 && (
                <label>
                  Cloud account
                  <select
                    value={target.connection || ""}
                    onChange={(e) => void load(e.target.value)}
                  >
                    <option value="" disabled>
                      Choose an account
                    </option>
                    {connections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} · {providers[c.provider]}{" "}
                        {c.project || c.region}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {current && <small>SSH key · {keyLabel(current)}</small>}
              {rows?.length === 0 && (
                <div className="fd-note">
                  No running servers found. Check the selected project or region
                  and refresh.
                </div>
              )}
              {!!rows?.length && current && (
                <label>
                  Existing server
                  <select
                    required
                    value={JSON.stringify([target.server, target.host])}
                    onChange={(e) => {
                      if (!e.target.value)
                        return change({
                          ...target,
                          server: undefined,
                          host: "",
                        });
                      const [server, host] = JSON.parse(e.target.value);
                      const chosen = { ...target, server, host };
                      change(chosen);
                      if (hybrid) void check("checkHost", chosen);
                    }}
                  >
                    <option value="">Select a running server</option>
                    {rows.flatMap((r) =>
                      r.ips.map((ip) => (
                        <option
                          key={r.id + ":" + ip}
                          value={JSON.stringify([r.id, ip])}
                        >
                          {r.name} · {ip} {r.zone} · {r.id}
                        </option>
                      )),
                    )}
                  </select>
                </label>
              )}
              {target.host && (
                <small>
                  SSH login · {hostLabel(target)}. Private addresses require a
                  network route from this computer.
                </small>
              )}
              <small>
                Use a trusted Linux VM with glibc 2.38+ and SSH forwarding.
                We’ll check for missing tools before deployment.
              </small>
            </>
          ) : (
            <>
              <label>
                Server address
                <input
                  required
                  value={target.host}
                  placeholder="Hostname or IP address"
                  onChange={(e) =>
                    change({ ...target, host: e.target.value.trim() })
                  }
                />
              </label>
              <div className="fd-ssh-fields">
                <label>
                  SSH user
                  <input
                    required
                    autoCapitalize="none"
                    value={target.user}
                    onChange={(e) =>
                      change({ ...target, user: e.target.value.trim() })
                    }
                  />
                </label>
                <label>
                  SSH port
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    required
                    value={target.port || ""}
                    onChange={(e) =>
                      change({ ...target, port: Number(e.target.value) })
                    }
                  />
                </label>
              </div>
              <details>
                <summary>SSH files and server requirements</summary>
                <p>
                  Use a trusted, non-root account. Verify the SSH host key
                  independently and add it to known_hosts. The server needs
                  Node.js 22+, glibc 2.38+, bash, curl, jq, OpenSSL, tar and SSH
                  forwarding. Ubuntu 24.04 is one option.
                </p>
                <label>
                  SSH identity file on this computer
                  <input
                    autoComplete="off"
                    placeholder="Optional absolute path"
                    value={target.identityFile || ""}
                    onChange={(e) =>
                      change({
                        ...target,
                        identityFile: e.target.value.trim() || undefined,
                      })
                    }
                  />
                </label>
                <label>
                  Known hosts file on this computer
                  <input
                    autoComplete="off"
                    placeholder="Default SSH known_hosts"
                    value={target.knownHosts || ""}
                    onChange={(e) =>
                      change({
                        ...target,
                        knownHosts: e.target.value.trim() || undefined,
                      })
                    }
                  />
                </label>
                <small>
                  Enter file paths only. Never paste private keys or passwords.
                </small>
              </details>
            </>
          )}
          <button
            type="button"
            className="fd-button"
            disabled={!target.host || !target.user || !target.port || busy}
            onClick={() => void check()}
          >
            {busy
              ? progress || "Working…"
              : checked
                ? "Check again"
                : "Check connection"}
          </button>
          {error && (
            <div className="fd-note warn" role="alert">
              {error}
            </div>
          )}
          {needsLogin &&
            current &&
            (current.generated || hybrid) &&
            target.connection === current.id && (
              <div className="fd-note">
                <strong>
                  {hybrid
                    ? "Check hybrid SSH access"
                    : "Authorize the Vault key"}{" "}
                  on {hostLabel(target)}
                </strong>
                <p>
                  {hybrid
                    ? "Use an existing login to check the server. This read-only check uses the server’s current SSH settings, which may be classical."
                    : "Use an existing login for this user to add the public key without replacing other keys."}
                </p>
                <small style={{ overflowWrap: "anywhere" }}>
                  {current.fingerprint}
                </small>
                <label>
                  Existing SSH identity file (optional)
                  <input
                    placeholder="Leave blank for the SSH agent"
                    value={bootstrap}
                    onChange={(e) => {
                      setBootstrap(e.target.value);
                      setReview(undefined);
                    }}
                  />
                </label>
                {hybrid && !review && (
                  <button
                    type="button"
                    className="fd-button"
                    onClick={() => void check("probeSSH")}
                  >
                    Check OpenSSH support
                  </button>
                )}
                {review?.reason === "authorization" && (
                  <p>
                    The server recognizes the key format. Verify the account
                    allows this key. Authorization will append the public key
                    and test the login.
                  </p>
                )}
                {(!hybrid || review?.reason === "authorization") &&
                  current.generated && (
                    <button
                      type="button"
                      className="fd-button"
                      onClick={() => void check("authorizeKey")}
                    >
                      Authorize Vault key
                    </button>
                  )}
                {review && review.reason !== "authorization" && (
                  <>
                    <p>
                      Original login verified.{" "}
                      {review.reason === "exchange"
                        ? "The server cannot negotiate the required hybrid key exchange."
                        : "The server cannot use this hybrid public key format."}
                    </p>
                    <strong>
                      Install private OpenSSH 10.6p2 · Linux {review.arch}
                    </strong>
                    <p>
                      Install under ~/.grph-tools for this user only. The system
                      SSH service, its keys, configuration and ports stay
                      unchanged. No sudo or restart is required.
                    </p>
                    <p>
                      Keep this original login available. It carries a separate
                      hybrid session on every connection. Vault will save the
                      route only after both logins work. Only proceed on a
                      server you administer.
                    </p>
                    <button
                      type="button"
                      className="fd-button"
                      onClick={() => void check("installSSH")}
                    >
                      Install and verify OpenSSH
                    </button>
                  </>
                )}
                {!review && (
                  <p>
                    If you cannot log in, use the provider console to restore
                    access first.
                  </p>
                )}
              </div>
            )}
          {privateSSH && (
            <p role="status">
              Private OpenSSH verified. Keep the original SSH login available
              for this server. Back up your Vault after installation.
            </p>
          )}
          {missing.length > 0 && (
            <div className="fd-note" role="status">
              <strong>Prepare {hostLabel(target)}</strong>
              <p>
                SSH connected. Missing software includes {missing.join(", ")}.
              </p>
              {missing.some((x) => !x.startsWith("Node.js")) && (
                <p>
                  We’ll refresh the package index and install the listed system
                  tools and their dependencies using apt. This needs
                  non-interactive sudo access.
                </p>
              )}
              {missing.some((x) => x.startsWith("Node.js")) && (
                <p>
                  We’ll download Node.js from nodejs.org, verify its checksum
                  and install it under ~/.grph-tools for this account.
                </p>
              )}
              <button
                type="button"
                className="fd-button"
                onClick={() => void check("prepareHost")}
              >
                Install missing software
              </button>
            </div>
          )}
          {checked && (
            <div className="fd-inline">
              <Check />
              SSH verified · {checked} · Software ready
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
