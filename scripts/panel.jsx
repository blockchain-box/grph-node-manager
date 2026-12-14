import { Cleanup } from "./cleanup.jsx";
export { NodeDocs } from "./docs.jsx";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { createWallet, connectWallet, sendEnrollment } from "./alchemy.js";
import css from "./panel.css";

const chains = { local: 39876, dev: 19876, test: 29876, main: 9876 };
const platforms = {
  aws: "AWS",
  azure: "Azure",
  gcp: "Google Cloud",
  hetzner: "Hetzner",
  digitalocean: "DigitalOcean",
};
const actions = {
  status: "Check status",
  start: "Start",
  stop: "Stop",
  restart: "Restart",
  identity: "Public identity",
  logs: "View logs",
  validate: "Validate release",
  backup: "Back up",
  upgrade: "Upgrade",
};
const staking = {
  registerValidator: "Register a validator",
  registerSentry: "Register a sentry",
  applyToSentry: "Apply to a sentry",
  approveApplication: "Approve an application",
  rejectApplication: "Reject an application",
  cancelApplication: "Cancel an application",
};
const storage = "grph-node-profiles-v1";
function profiles() {
  try {
    const saved = JSON.parse(localStorage.getItem(storage));
    return Array.isArray(saved)
      ? saved.filter(
          (p) => p?.name && p.target?.type && Object.hasOwn(chains, p.network),
        )
      : [];
  } catch {
    return [];
  }
}
function select(label, value, options, change) {
  return (
    <label>
      {label}
      <select value={value} onChange={(event) => change(event.target.value)}>
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}
function Enrollment({ operation, identity }) {
  const validator = operation === "registerValidator";
  if (operation === "applyToSentry")
    return (
      <label>
        Sentry address
        <input required name="sentryId" placeholder="0x…" />
      </label>
    );
  if (!operation.startsWith("register"))
    return (
      <label>
        Application ID
        <input required name="applicationId" inputMode="numeric" />
      </label>
    );
  return (
    <>
      {validator ? (
        <>
          <p>Only the owner signs registration in Alchemy Wallet. The validator uses its consensus key to sign blocks and needs no transaction wallet.</p>
          <label>
            Consensus public key · Base64
            <textarea required name="consensusPublicKey"
              defaultValue={identity.consensusPublicKey || ""} rows={2} />
          </label>
          <label>
            Stake in GRPH
            <input required name="stake" inputMode="decimal" />
          </label>
          <p>After registration, use the owner wallet to apply to a sentry. Exchange public transport keys and node IDs privately with the sentry operator. Never share private keys.</p>
        </>
      ) : (
        <>
          <label>
            Comet node ID
            <input required name="nodeId" defaultValue={identity.nodeId} />
          </label>
          <label>
            Encryption public key
            <input required name="encryptionPublicKey" />
          </label>
          <label>
            Sentry address
            <input required name="sentryId" placeholder="0x…" />
          </label>
          <div className="gp-grid">
            <label>
              Sentry name
              <input required name="name" />
            </label>
            <label>
              Country
              <input required name="country" />
            </label>
            <label>
              Public host
              <input required name="host" />
            </label>
            <label>
              Port
              <input required name="port" type="number" min="1" max="65535" />
            </label>
            <label>
              Capacity
              <input required name="capacity" type="number" min="1" max="999" />
            </label>
          </div>
        </>
      )}
    </>
  );
}

const localLaunch = typeof window !== "undefined" && window.location.pathname === "/local/overview" &&
  new URLSearchParams(window.location.search).get("grph") === "local";

export function NodePanel({ panelRef, execute, network = "dev", foundation, rehearsal }) {
  const [release, setRelease] = useState(null);
  const [advanced, setAdvanced] = useState(false);
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!localLaunch || !rehearsal || window.location.pathname !== "/local/overview") return;
    const panel = dialog.current;
    setSaved(profiles());
    panel.showModal();
    const timer = setTimeout(loadLocal, 0);
    return () => { clearTimeout(timer); panel.close(); };
  }, []);
  async function loadLocal() {
    setChecking(true);
    setAdvanced(false);
    setNotice("");
    setRelease(null);
    try {
      const info = await rehearsal();
      if (info.error) throw Error(info.error);
      const name = foundation ? "foundation-local" : "participant-local";
      // Consoles started before profile discovery was available only return a release.
      const recent = info.installed === undefined && profiles().find(p =>
        p.network === "local" && p.name === name && p.target.type === "home");
      const role = info.installed ? info.role : recent?.role || (foundation ? "validator" : "rpc");
      change({network:"local", target:{type:"home"}, role, name});
      setSync("block");
      setPeerTls(false);
      setRpcTls(false);
      setTunnel(false);
      if (info.installed || recent) {
        switchMode("Manage");
        setAction("validate");
        setNotice(info.installed
          ? name + " is installed · " + role + " · v" + info.version + ". Validate the existing release before starting."
          : "Resuming the saved " + name + " profile. Validate the existing release before starting.");
        return;
      }
      setRelease(info);
    } catch (error) {
      setNotice(error.message);
    } finally {
      setChecking(false);
    }
  }
  const dialog = useRef(null),
    wallet = useRef(null);
  const [saved, setSaved] = useState([]),
    [mode, setMode] = useState("Deploy"),
    [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null),
    [identity, setIdentity] = useState({});
  const empty = {
    network: Object.hasOwn(chains, network) ? network : "dev",
    name: "",
    role: "validator",
    target: { type: "home" },
  };
  const [node, setNode] = useState(empty),
    [sync, setSync] = useState("block"),
    [action, setAction] = useState("status");
  const [peerTls, setPeerTls] = useState(false),
    [rpcTls, setRpcTls] = useState(false);
  const [tunnel, setTunnel] = useState(false);
  const [walletRpc,setWalletRpc]=useState("keep");
  const [operation, setOperation] = useState("registerValidator");
  const { name, role, target } = node;
  const remote = ["ssh", "cloud"].includes(target.type);
  const localNetwork = mode === "Reset network";
  const danger = localNetwork || mode === "Danger zone";
  const deploy = mode === "Deploy",
    enroll = mode === "Enroll";
  const guided = release && deploy && !advanced;
  const requiresApproval =
    ["test", "main"].includes(node.network) &&
    (deploy || (!enroll && action === "upgrade"));
  function change(next) {
    setNotice("");
    if (next.network !== "local" || next.target.type !== "home") setRelease(null);
    setWalletRpc("keep");
    setNode(next);
    setResult(null);
    setIdentity({});
  }
  function edit(key, value) {
    change({ ...node, target: { ...target, [key]: value } });
  }
  function switchMode(next) {
    setNotice("");
    setPeerTls(false);
    setRpcTls(false);
    setMode(next);
    setWalletRpc("keep");
    setAdvanced(false);
    setResult(null);
    setOperation(role === "sentry" ? "registerSentry" : "registerValidator");
  }
  useImperativeHandle(panelRef, () => ({
    open(next, preset) {
      if (busy) return;
      setSaved(profiles());
      switchMode(next);
      if (next === "Manage") setAction(Object.hasOwn(actions, preset) ? preset : "status");
      if (next === "Enroll" && Object.hasOwn(staking, preset)) setOperation(preset);
      dialog.current.showModal();
      dialog.current.scrollTop = 0;
    },
  }));
  async function run(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const requested = event.nativeEvent.submitter?.value;
    setBusy(true);
    setResult(null);
    try {
      if (enroll && requested !== "identity") {
        const chain = chains[node.network];
        if (operation === "registerSentry") {
          data.capacity = Number(data.capacity);
          data.port = Number(data.port);
        }
        wallet.current ??= createWallet({ appName: "GRPH node manager" });
        dialog.current.close();
        const account = await connectWallet(wallet.current, chain);
        const hash = await sendEnrollment(wallet.current, chain, account, {
          ...data,
          type: operation,
        });
        setResult({
          text:
            "Submitted to chain " +
            chain +
            ". Check confirmation in Alchemy Wallet.\n" +
            hash,
        });
        return;
      }
      const command = deploy ? "deploy" : enroll ? "identity" : action;
      if (
        ["stop", "restart", "upgrade"].includes(command) &&
        !window.confirm(
          actions[command] +
            " " +
            name +
            " on " +
            node.network +
            " at " +
            (target.host || "home") +
            "?",
        )
      )
        return;
      const request = { ...node, action: command };
      if (["start","restart"].includes(command) && ["rpc","archive"].includes(role) && walletRpc!=="keep")
        request.walletRpc=walletRpc;
      if (deploy) {
        if (
          !data.publicKey.trim().startsWith("-----BEGIN PUBLIC KEY-----") ||
          /PRIVATE KEY/.test(data.publicKey)
        )
          throw Error("Use only the foundation’s public PEM key.");
        Object.assign(request, {
          sync,
          manifestUrl: data.manifestUrl.trim(),
          publicKey: data.publicKey.trim(),
        });
        if (data.transport) {
          request.transport = {
            endpoint: role === "validator" ? "home" : "sentry",
            identity: data.identity,
            policy: data.policy,
          };
          if (role === "sentry") request.transport.homeNodeId = data.homeNodeId;
        }
        if (data.signerSocket) request.signerSocket = data.signerSocket;
      }
      if (data.peerTls) {
        request.peerTls = {
          ca: data.peerCA,
          cert: data.peerCert,
          key: data.peerKey,
        };
        if (data.tunnelTlsName)
          request.peerTls.tunnelTlsName = data.tunnelTlsName;
      }
      if (data.rpcTls)
        request.rpcTls = { cert: data.rpcCert, key: data.rpcKey };
      if (requiresApproval) request.approveStage = data.approve === "on";
      if (command === "upgrade")
        Object.assign(request, {
          release: data.release,
          releaseSha256: data.releaseSha256,
        });
      if (command === "backup")
        Object.assign(request, {
          output: data.output,
          recipient: data.recipient,
        });
      setNotice("");
      const { stdout, stderr } = await execute(request);
      let solanaUrl;
      let text = stdout || stderr || actions[command] + " completed.";
      if (command === "identity" || command === "status" || deploy) {
        try {
          const info = JSON.parse(stdout);
          if (command === "identity") setIdentity(info);
          if (command === "status" && /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(info.solanaRpcUrl)) solanaUrl=info.solanaRpcUrl;
          text = JSON.stringify(info, null, 2);
        } catch {
          /* Preserve plain launcher output. */
        }
      }
      const list = [
        node,
        ...profiles().filter((p) => JSON.stringify(p) !== JSON.stringify(node)),
      ].slice(0, 40);
      setSaved(list);
      try {
        localStorage.setItem(storage, JSON.stringify(list));
      } catch {
        text += "\nBrowser profile storage is unavailable.";
      }
      if (deploy) {
        setMode("Manage");
        setRelease(null);
        setAction("validate");
        setPeerTls(false);
        setRpcTls(false);
        text = "Installed. Validate the release, then configure peer TLS before starting.\n" + text;
      }
      setResult({ text, solanaUrl });
    } catch (error) {
      const message = error.message || String(error);
      if (deploy && (/^EEXIST:.*mkdir/.test(message) || message.startsWith("Node " + name + " is already installed on "))) {
        setRelease(null);
        switchMode("Manage");
        setAction("validate");
        setNotice(name + " already has a folder on " + node.network + ". Nothing was overwritten. Validate the existing installation or choose Deploy and enter a new name.");
      } else {
        setResult({ error: true, text: message });
      }
    } finally {
      if (!dialog.current.open) dialog.current.showModal();
      setBusy(false);
    }
  }
  return (
    <>
      <style>{css}</style>
      <button
        type="button"
        className="grph-open"
        aria-haspopup="dialog"
        disabled={busy}
        onClick={() => {
          setSaved(profiles());
          dialog.current.showModal();
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M10 3 3 16h14z" />
          <circle cx="10" cy="3" r="2" fill="Canvas" />
          <circle cx="3" cy="16" r="2" fill="Canvas" />
          <circle cx="17" cy="16" r="2" fill="Canvas" />
        </svg>
        GRPH nodes
      </button>
      <dialog
        ref={dialog}
        className="grph-panel"
        aria-label="GRPH nodes"
        onClose={()=>{ if(danger) switchMode("Manage"); }}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <form onSubmit={danger ? e=>e.preventDefault() : run} autoComplete="off">
          <div className="gp-row">
            <h2>GRPH nodes</h2>
            <button
              type="button"
              disabled={busy}
              onClick={() => dialog.current.close()}
            >
              Close
            </button>
          </div>
          <fieldset disabled={busy || checking}>
            {!guided && <div className="gp-tabs">
              {["Deploy", "Manage", "Enroll", "Danger zone", "Reset network"].map((tab) => (
                <button
                  type="button"
                  key={tab}
                  aria-pressed={mode === tab}
                  onClick={() => switchMode(tab)}
                >
                  {tab}
                </button>
              ))}
            </div>}
            {!localNetwork && <>
            {deploy && rehearsal && (
              <section className="gp-intro" aria-label="Release setup">
                <strong>{foundation ? "Foundation node" : "Independent participant"} · {release ? "Local rehearsal" : "Choose a release"}</strong>
                {release ? <>
                  <p role="status">Signature verified · v{release.version} · {release.platform}</p>
                  <p>{foundation ? "Install a local validator profile. This does not create a network or grant voting power." :
                    "Install a separate local profile. The RPC role follows the chain without voting."}</p>
                  <p>After installation, choose Validate release. Starting requires peer TLS and a running peer.</p>
                  <details><summary>What is needed for shared Dev?</summary>
                    {foundation ? <ol>
                      <li>Review the Dev network profile and collect signed genesis transactions.</li>
                      <li>Create the shared genesis offline and start the founding peer with its original keys.</li>
                      <li>Publish a signed Dev release with reachable peers and distribute its public key separately.</li>
                      <li>Provide each operator with unique peer TLS credentials.</li>
                    </ol> : <ol>
                      <li>Get the Dev manifest URL, trusted public key and peer TLS files from the foundation.</li>
                      <li>Use a separate host with access to the registry and peers. A loopback URL only works on this computer.</li>
                      <li>Choose Dev, install and validate. Start with peer TLS and check status for advancing blocks.</li>
                    </ol>}
                    <p>The local registry serves only Local. No shared Dev genesis is included.</p>
                  </details>
                  <div className="gp-row">
                    <button type="button" onClick={()=>{setAdvanced(!advanced); setTunnel(false); setPeerTls(false); setRpcTls(false);}}>{advanced ? "Simple setup" : "More options"}</button>
                    <button type="button" onClick={()=>setRelease(null)}>Enter another release</button>
                  </div>
                </> : <>
                  <p>{foundation ? "Install from an existing genesis. Creating a network requires signed genesis transactions and an offline release." :
                    "Ask the foundation for the signed URL and confirm its public key separately. Choose RPC to follow the chain without validating."}</p>
                  <button type="button" onClick={loadLocal}>{checking ? "Checking signature…" : "Use local rehearsal"}</button>
                  {notice && <p role="alert">{notice}</p>}
                </>}
              </section>
            )}
            {mode === "Manage" && notice && <p className="gp-intro" role="status">{notice}</p>}
            {saved.length > 0 &&
              select(
                "Recent nodes on this browser",
                String(
                  saved.findIndex(
                    (p) => JSON.stringify(p) === JSON.stringify(node),
                  ),
                ),
                Object.fromEntries([
                  ["-1", "New profile"],
                  ...saved.map((p, i) => [
                    i,
                    p.name +
                      " · " +
                      p.network +
                      " · " +
                      (p.target.host || "Home"),
                  ]),
                ]),
                (i) => {
                  setRelease(null);
                  change(saved[i] || empty);
                  if (!danger) switchMode(saved[i] ? "Manage" : "Deploy");
                  setAction("status");
                },
              )}
            <div className="gp-grid">
              {select(
                "Network",
                node.network,
                { local: "Local", dev: "Dev", test: "Test", main: "Main" },
                (network) => change({ ...node, network }),
              )}
              <label>
                Node name
                <input
                  required
                  value={name}
                  onChange={(e) => change({ ...node, name: e.target.value })}
                  pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,62}"
                  placeholder="validator-01"
                />
              </label>
              {select(
                "Location",
                target.type,
                {
                  home: "Home · this computer",
                  ssh: "SSH server",
                  cloud: "Existing cloud VM",
                },
                (type) =>
                  change({
                    ...node,
                    target:
                      type === "home"
                        ? { type }
                        : {
                            type,
                            port: 22,
                            ...(type === "cloud" ? { provider: "aws" } : {}),
                          },
                  }),
              )}
              {deploy &&
                select(
                  "Role",
                  role,
                  {
                    validator: "Validator",
                    sentry: "Sentry",
                    rpc: "RPC",
                    archive: "Archive",
                  },
                  (role) => change({ ...node, role }),
                )}
              {target.type === "cloud" &&
                select("Provider", target.provider, platforms, (provider) =>
                  edit("provider", provider),
                )}
              {remote && (
                <>
                  <label>
                    SSH host
                    <input
                      required
                      value={target.host || ""}
                      onChange={(e) => edit("host", e.target.value)}
                    />
                  </label>
                  <label>
                    SSH user
                    <input
                      required
                      value={target.user || ""}
                      onChange={(e) => edit("user", e.target.value)}
                    />
                  </label>
                  <label>
                    SSH port
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      required
                      value={target.port || ""}
                      onChange={(e) => edit("port", Number(e.target.value))}
                    />
                  </label>
                </>
              )}
              {target.type === "cloud" && (
                <label>
                  Instance ID · optional
                  <input
                    value={target.instanceId || ""}
                    onChange={(e) =>
                      edit("instanceId", e.target.value || undefined)
                    }
                  />
                </label>
              )}
            </div>
            {remote && (
              <p>
                Use a trusted host with Node.js 22+ and the GRPH launcher tools.
                Verify its SSH fingerprint first and load your key in your SSH
                agent.
              </p>
            )}
            </>}
            {danger ? <Cleanup localNetwork={localNetwork} key={localNetwork ? mode : mode+JSON.stringify(node)} node={node} saved={saved}
              execute={execute} busy={busy} setBusy={setBusy} forget={matches=>{
                const remaining = profiles().filter(p=>!matches(p));
                if (localNetwork) change(empty);
                setSaved(remaining);
                setIdentity({});
                try {
                  localStorage.setItem(storage, JSON.stringify(remaining));
                } catch {}
              }} /> : <>
            {deploy ? (
              <>
                {release ? <p>Block sync · replay from genesis</p> : select(
                  "First sync",
                  sync,
                  {
                    block: "Block sync · replay from genesis",
                    state: "State sync · use a trusted snapshot",
                  },
                  setSync,
                )}
                {sync === "state" && (
                  <p>
                    The signed release must include two RPC witnesses and a
                    recent trusted block.
                  </p>
                )}
                {role === "validator" && node.network === "main" && (
                  <label>
                    External signer socket
                    <input
                      name="signerSocket"
                      required
                      placeholder="/run/grph/signer.sock"
                    />
                  </label>
                )}
                {!guided && ["validator", "sentry"].includes(role) && (
                  <>
                    <label className="gp-approve">
                      <input
                        type="checkbox"
                        name="transport"
                        checked={tunnel}
                        onChange={(event) => setTunnel(event.target.checked)}
                      />
                      Use a private home–sentry connection
                    </label>
                    {tunnel && (
                      <>
                        <p>
                          Exchange the public transport keys through an authenticated
                          private channel. Pin the other host’s key in your peer policy
                          and keep the private identity on this host. Enter paths only.
                        </p>
                        <label>
                          Transport identity path
                          <input
                            required
                            name="identity"
                            placeholder="/path/to/identity.json"
                          />
                        </label>
                        <label>
                          Peer policy path
                          <input
                            required
                            name="policy"
                            placeholder="/path/to/peer.yml"
                          />
                        </label>
                        {role === "sentry" && (
                          <label>
                            Home validator node ID
                            <input
                              required
                              name="homeNodeId"
                              pattern="[a-fA-F0-9]{40}"
                            />
                          </label>
                        )}
                      </>
                    )}
                  </>
                )}
                {release ? <>
                  <input type="hidden" name="manifestUrl" value={release.manifestUrl} />
                  <input type="hidden" name="publicKey" value={release.publicKey} />
                  <details className="gp-release"><summary>Verified release details</summary>
                    <p>{release.manifestUrl}</p><code>{release.publicKey}</code>
                  </details>
                </> : <><label>
                  Signed release URL
                  <input
                    key={node.network}
                    type="url"
                    required
                    name="manifestUrl"
                    placeholder="https://…/active.json"
                  />
                </label>
                <label>
                  Foundation public key · PEM
                  <textarea
                    key={node.network}
                    name="publicKey"
                    rows={3}
                    required
                    placeholder="-----BEGIN PUBLIC KEY-----"
                  />
                </label>
                <p>
                  Confirm the public key independently. Deployment verifies the
                  release and genesis before initializing a new node.
                </p></>}
              </>
            ) : enroll ? (
              <>
                {select(
                  "Staking transaction",
                  operation,
                  staking,
                  setOperation,
                )}
                {operation.startsWith("register") && (
                  <button type="submit" formNoValidate value="identity">
                    Read public identity from node
                  </button>
                )}
                <Enrollment
                  key={operation + JSON.stringify(identity)}
                  operation={operation}
                  identity={identity}
                />
                <p>
                  Use Alchemy Wallet on chain {chains[node.network]}.
                  The owner pays fees and any bond. Approval and positive
                  voting power are required to validate.
                </p>
              </>
            ) : (
              <>
                {select("Node action", action, actions, (next) => {
                  setNotice("");
                  setAction(next);
                  setResult(null);
                })}
                {["start","restart"].includes(action) && ["rpc","archive"].includes(role) && <>
                  {select("Wallet RPC services",walletRpc,{keep:"Keep current settings",standalone:"Solana RPC · HTTP only",both:"Solana RPC and TLS gateway",gateway:"TLS gateway only",off:"Disable both"},setWalletRpc)}
                  <p>Standalone Solana RPC uses local Cosmos REST, gRPC and EVM RPC. Choose Check status after startup to copy its URL.</p>
                </>}
                {action === "backup" && (
                  <>
                    <label>
                      New backup file path on host
                      <input name="output" required />
                    </label>
                    <label>
                      Encryption recipient fingerprint
                      <input name="recipient" required />
                    </label>
                  </>
                )}
                {action === "upgrade" && (
                  <>
                    <label>
                      Release manifest path on host
                      <input
                        name="release"
                        required
                        placeholder="/opt/releases/v2/release.yml"
                      />
                    </label>
                    <label>
                      Trusted SHA-256
                      <input
                        required
                        name="releaseSha256"
                        pattern="[a-fA-F0-9]{64}"
                      />
                    </label>
                    <p>
                      Stop the node at the scheduled halt and preserve a backup
                      first.
                    </p>
                  </>
                )}
              </>
            )}
            {!guided && (deploy || (!enroll && ["start", "restart"].includes(action))) && (
              <>
                <p>
                  Joined nodes need peer TLS before starting. Enter absolute
                  file paths on the node host or reuse its saved settings. Never
                  paste key contents.
                </p>
                <label className="gp-approve">
                  <input
                    type="checkbox"
                    name="peerTls"
                    checked={peerTls}
                    onChange={(event) => setPeerTls(event.target.checked)}
                  />
                  Set peer TLS paths
                </label>
                {peerTls && (
                  <>
                    <label>
                      Peer CA certificate
                      <input
                        required
                        pattern="/.+"
                        name="peerCA"
                        placeholder="/etc/grph/ca.crt"
                      />
                    </label>
                    <div className="gp-grid">
                      <label>
                        Peer certificate
                        <input
                          required
                          pattern="/.+"
                          name="peerCert"
                          placeholder="/etc/grph/peer.crt"
                        />
                      </label>
                      <label>
                        Peer key path
                        <input
                          required
                          pattern="/.+"
                          name="peerKey"
                          placeholder="/etc/grph/peer.key"
                        />
                      </label>
                    </div>
                    {(!deploy || (role === "sentry" && tunnel)) && (
                      <label>
                        Home TLS name · sentry tunnels only
                        <input
                          name="tunnelTlsName"
                          required={deploy}
                          placeholder="validator.example.org"
                        />
                      </label>
                    )}
                  </>
                )}
                <label className="gp-approve">
                  <input
                    type="checkbox"
                    name="rpcTls"
                    checked={rpcTls}
                    onChange={(event) => setRpcTls(event.target.checked)}
                  />
                  Set RPC gateway TLS paths
                </label>
                {rpcTls && (
                  <div className="gp-grid">
                    <label>
                      RPC certificate
                      <input
                        required
                        pattern="/.+"
                        name="rpcCert"
                        placeholder="/etc/grph/rpc.crt"
                      />
                    </label>
                    <label>
                      RPC key path
                      <input
                        required
                        pattern="/.+"
                        name="rpcKey"
                        placeholder="/etc/grph/rpc.key"
                      />
                    </label>
                  </div>
                )}
              </>
            )}
            {requiresApproval && (
              <label className="gp-approve">
                <input type="checkbox" name="approve" required />I approve this
                operation on {node.network}.
              </label>
            )}
            <button type="submit" className="gp-cta" value="run">
              {busy
                ? "Working…"
                : deploy
                  ? release ? "Install local node" : "Verify and install"
                  : enroll
                    ? "Review in Alchemy Wallet"
                    : actions[action]}
            </button>
            </>}
          </fieldset>
          {result?.solanaUrl && <section aria-label="Node details">
            <strong>Solana RPC URL</strong> <code>{result.solanaUrl}</code>
            <button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(result.solanaUrl);setNotice("Solana URL copied.")}catch{setNotice("Select the URL to copy it.")}}}>Copy Solana RPC URL</button>
            {remote && <p>This address is on the remote node. Forward the port over SSH before connecting locally.</p>}
          </section>}
          {result && (
            <pre ref={element => element?.scrollIntoView?.({block:"nearest"})} role={result.error ? "alert" : "status"}>{result.text}</pre>
          )}
        </form>
      </dialog>
    </>
  );
}
