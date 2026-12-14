import NodeLogs from "./NodeLogs";
import RestoreNetwork from "./RestoreNetwork";
import BackupButton from "./BackupButton";
import RemoveData from "./RemoveData";
import { hostLabel } from "./RunLocation";
import type { ComponentType, ReactNode } from "react";
import type { ProfileNodesProps } from "./ProfileNodes";
import type { Network, NodeInfo } from "./types";
import { request } from "./runtime";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { NodePanel } from "@grph-net/node-manager/panel";
import {
  Activity,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleDashed,
  FileCheck2,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  PackageCheck,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Globe,
} from "lucide-react";
import Vault from "./Vault";
import "./foundation.css";

type Inventory = { nodes: NodeInfo[]; vault: boolean; configured: boolean };
type Release = {
  manifestUrl: string;
  publicKey: string;
  version: string;
  platforms: string[];
  genesis: string;
  native: string;
  peers: number;
};
const networks: Record<string, string> = {
  local: "Local",
  dev: "Development",
  test: "Testnet",
  main: "Mainnet",
};
const nav = [
  ["overview", "Overview", LayoutDashboard],
  ["create", "Network setup", Plus],
  ["nodes", "Nodes", Server],
  ["guide", "Guide", BookOpen],
  ["releases", "Releases", PackageCheck],
  ["websites", "Websites", Globe],
  ["vault", "Vault", LockKeyhole],
] as const;
const titles: Record<string, string> = {
  overview: "Network overview",
  create: "Network setup",
  nodes: "Nodes",
  releases: "Releases",
  websites: "Website deployments",
  vault: "Secrets & certificates",
  guide: "Operator guide",
  deploy: "Add node",
};
const descriptions: Record<string, string> = {
  create:
    "Choose this computer or a cloud VM, create genesis and issue peer certificates.",
  nodes: "Monitor sync and resource usage, manage nodes or connect a new one.",
  websites:
    "Publish from GitHub to Cloudflare. The selected network sets the default address and app endpoints.",
  vault:
    "One encrypted vault serves all profiles. Each network has separate peer credentials.",
  releases:
    "All profiles share signed operator software. Upgrades and genesis stay specific to each network.",
  guide:
    "Start with a local rehearsal. Move to a shared network only when its founding operators are ready.",
  deploy: "Connect a new node to the selected network profile.",
};
export function post<T>(path: string, data: unknown) {
  return request<T>(path, { method: "POST", body: JSON.stringify(data) });
}
function readForm(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}
function showOutput(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

type WorkspaceProps = {
  session: string | null;
  ProfileNodes: ComponentType<ProfileNodesProps>;
  renderCloudflareConnections: (onChange: () => void) => ReactNode;
  NetworkWizard?: ComponentType<{
    network: string;
    vault: boolean;
    refresh: () => void;
  }>;
  Websites?: ComponentType<{ base: string; exists: boolean }>;
};

export default function Foundation(props: WorkspaceProps) {
  const { network } = useParams();
  return <ProfileWorkspace key={network} {...props} />;
}

function ProfileWorkspace({
  session,
  ProfileNodes,
  NetworkWizard,
  Websites,
  renderCloudflareConnections,
}: WorkspaceProps) {
  const participant = !NetworkWizard;
  const { network = "local", section = "overview" } = useParams();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    error?: boolean;
    text: string;
    details?: string;
  } | null>(null);
  const removed = (scope: string) =>
    setResult({
      text:
        "Removed " +
        scope +
        " and its data. Saved credentials remain in Vault.",
    });
  const [connected, setConnected] = useState<string[]>([]);
  const [validated, setValidated] = useState<string[]>([]);
  const [issued, setIssued] = useState<string[]>([]);
  const [review, setReview] = useState<{ name: string; role: string } | null>(
    null,
  );
  const [tool, setTool] = useState("");
  const feedback = useRef<HTMLDivElement>(null);
  const base = "/foundation/" + network + "/";
  const local = network === "local";
  const inventory = useQuery({
    queryKey: ["foundation", network],
    queryFn: () => request<Inventory>("/foundation?network=" + network),
    enabled: !!session,
    retry: false,
  });
  const profile = useQuery({
    queryKey: ["network-profile", network],
    queryFn: () =>
      request<Network>(
        network === "dev"
          ? "/foundation/devnet"
          : "/foundation/profiles/" + network,
      ),
    enabled:
      !!session &&
      ["overview", "nodes", "vault", "deploy", "releases"].includes(section),
    refetchInterval: 5000,
    retry: false,
  });
  const selectedProfile = profile.data?.digest ? profile.data : undefined;
  const release = useQuery({
    queryKey: ["signed-local"],
    queryFn: () => request<Release>("/foundation/release"),
    enabled:
      !!session &&
      ((!participant && section === "releases") ||
        (!!inventory.data?.configured && (section === "releases" || local))),
    retry: false,
  });
  const active =
    local && inventory.data?.configured && !release.isError
      ? release.data
      : undefined;
  const nodes = inventory.data?.nodes || [];
  const node =
    nodes.find((n) => n.name === search.get("node")) ||
    nodes.find((n) => !n.incomplete) ||
    nodes[0];
  const url = (page: string, name = node?.name) =>
    base + page + (name ? "?node=" + encodeURIComponent(name) : "");
  const refresh = async () => {
    await Promise.all([inventory.refetch(), profile.refetch()]);
    if (
      (inventory.data?.configured && local) ||
      (section === "releases" && (!participant || inventory.data?.configured))
    )
      await release.refetch();
  };
  useEffect(() => {
    setTool("");
    setReview(null);
    setResult(null);
    window.scrollTo(0, 0);
  }, [section, network, search]);
  useEffect(() => {
    if (section === "nodes" && search.has("separate") && node)
      document
        .getElementById("service-controls")
        ?.scrollIntoView({ block: "start" });
  }, [section, network, search, node?.name]);
  useEffect(() => {
    if (result) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  const key =
    node && [network, node.name, node.genesis, node.version].join("/");
  const verified = node && node.consistent && validated.includes(key);
  const hasCertificate =
    node && (node.tls || (local && issued.includes(node.name)));
  const conflict = node && active && node.genesis !== active.genesis;
  async function run(action: string, extra: Record<string, unknown> = {}) {
    if (busy) return;
    const name = action === "deploy" ? review?.name : node?.name;
    if (!name) return;
    if (action === "validate" && !node.consistent) {
      setResult({
        error: true,
        text: "The genesis file does not match this installation. Keep the node stopped and check its source.",
      });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const reply = await post<{ stdout: string; stderr: string }>(
        "/node-manager",
        { ...extra, action, network, name, target: { type: "home" } },
      );
      let summary = "";
      if (action === "status") {
        const status = JSON.parse(reply.stdout);
        const peers = Number(status.peers);
        summary =
          (peers > 0
            ? status.catching_up
              ? "Syncing with peers"
              : "Connected to peers"
            : "No peers connected") +
          " · Block " +
          status.height +
          " · " +
          peers +
          (peers === 1 ? " peer" : " peers") +
          " · Voting power " +
          status.voting_power +
          (peers === 0
            ? ". Check the bootstrap peer and peer certificates."
            : ". Check again to confirm the block height is rising.");
        setConnected((items) =>
          Number(status.peers) > 0 && Number(status.height) > 0
            ? [...items.filter((k) => k !== key), key]
            : items.filter((k) => k !== key),
        );
      }
      if (["start", "stop", "restart", "upgrade"].includes(action))
        setConnected((items) => items.filter((k) => k !== key));
      if (action === "validate") setValidated((v) => [...v, key]);
      if (action === "upgrade") setValidated((v) => v.filter((k) => k !== key));
      await Promise.all([inventory.refetch(), profile.refetch()]);
      if (action === "deploy") navigate(url("nodes", name));
      else {
        const messages: Record<string, string> = {
          validate: "Release validation passed for " + name + ".",
          status: "Node status",
          identity:
            "Public identity · Open details to copy the node ID or consensus public key.",
          start:
            "Start requested. Check status to confirm block height and peers.",
          stop: "Stop requested.",
          restart: "Restart requested. Check status to confirm.",
          upgrade: "Upgrade applied. Validate the release before restarting.",
          backup: "Encrypted backup created.",
        };
        setResult({
          text: summary || messages[action],
          details: showOutput(reply.stdout || reply.stderr || ""),
        });
        setTool("");
      }
    } catch (error) {
      if (action === "status")
        setConnected((items) => items.filter((k) => k !== key));
      if (action === "validate")
        setValidated((items) => items.filter((k) => k !== key));
      const text = (error as Error).message;
      setResult({
        error: true,
        text:
          action === "status"
            ? "No status response. The node may be stopped or still starting. Check the logs before retrying."
            : text,
        details: action === "status" ? text : undefined,
      });
      await Promise.all([inventory.refetch(), profile.refetch()]);
    } finally {
      setBusy(false);
    }
  }
  if (!session || inventory.error)
    return (
      <div className="fd locked">
        <LockKeyhole />
        <h1>Open your private console</h1>
        <p>
          {inventory.error?.message ||
            "Open the private session link from the launcher to manage this computer."}
        </p>
        <p>
          Run npm start and open the private link from the terminal. Keep it to
          yourself.
        </p>
      </div>
    );
  const steps = [
    {
      label: "Install a node",
      done: !!node && !node.incomplete,
      why: "A signed release supplies the programs and the shared starting state.",
      page: "deploy",
    },
    {
      label: "Validate the release",
      done: !!verified,
      why: "Check the installed configuration before starting the node. Validation leaves the node stopped.",
      page: "nodes",
    },
    {
      label: local ? "Prepare peer credentials" : "Configure peer credentials",
      done: !!hasCertificate,
      why: local
        ? "Create a private vault and issue a certificate so peers can authenticate this node."
        : "Obtain a certificate issued by this network’s peer authority. Configure the files on the node host.",
      page: local ? "vault" : "nodes",
    },
    {
      label: "Connect to a peer",
      done: connected.includes(key),
      why: "Confirm a founding peer is online and trusts the same authority. Start the node, then check for peers and increasing block height.",
      page: "nodes",
    },
  ];
  const next = node?.incomplete
    ? {
        label: "Inspect the existing folder",
        why: "This name is reserved. The files could not be verified. Preserve them and check the installation before proceeding.",
        page: "nodes",
      }
    : node && !node.consistent
      ? {
          label: "Review genesis mismatch",
          why: "The installed genesis differs from the original record. Preserve this node and check the network before starting.",
          page: "nodes",
        }
      : node?.halt
        ? {
            label: "Review scheduled upgrade",
            why: "An upgrade record exists. Verify the plan and prepare a backup before applying changes.",
            page: "releases",
          }
        : steps.find((s) => !s.done) || {
            label: "Monitor your node",
            why: "The last status check found connected peers. Check status again to confirm that the block height is increasing.",
            page: "nodes",
          };
  const table = (
    <div className="fd-box">
      <div className="fd-heading">
        <h2>Separate node installations</h2>
        <span>
          {nodes.length} {nodes.length === 1 ? "node" : "nodes"}
        </span>
      </div>
      {nodes.map((n) => (
        <Link
          className={
            "fd-row " + (section === "nodes" && node === n ? "selected" : "")
          }
          key={n.name}
          to={url("nodes", n.name) + (selectedProfile ? "&separate=1" : "")}
        >
          <span className="fd-icon">
            <Server />
          </span>
          <span className="fd-grow">
            <b>{n.name}</b>
            <small>
              {n.incomplete
                ? "Check installation"
                : n.role + " · installed from v" + n.version}
            </small>
          </span>
          <span className={"fd-pill " + (!n.consistent ? "warn" : "")}>
            {!n.consistent ? "Review" : n.halt ? "Halted" : "Installed"}
          </span>
          <ChevronRight />
        </Link>
      ))}
      {!nodes.length && <p>No separate {networks[network]} installations.</p>}
    </div>
  );
  const registry = (
    <div className="fd-box">
      <div className="fd-heading">
        <h2>Signed release</h2>
        {release.data && !release.isError && (
          <span className="fd-pill">
            <ShieldCheck /> Verified
          </span>
        )}
      </div>
      {!local && release.data && !release.isError ? (
        <>
          <h3>GRPH v{release.data.version}</h3>
          <p>Shared operator software · {release.data.platforms.join(", ")}</p>
          {participant ? (
            <>
              <p>
                Join {networks[network]} with its published genesis and peers.
              </p>
              <Link className="fd-button" to={base + "deploy"}>
                Add node
              </Link>
            </>
          ) : (
            <>
              <p>
                Only the software is shared. The {networks[network]} profile
                creates its own genesis and validator set.
              </p>
              <Link className="fd-button" to={base + "create"}>
                Open network setup
              </Link>
            </>
          )}
        </>
      ) : active ? (
        <>
          <h3>GRPH v{active.version}</h3>
          <p>
            Local rehearsal · {active.platforms.length} platforms ·{" "}
            {active.peers} bootstrap {active.peers === 1 ? "peer" : "peers"}
          </p>
          <details>
            <summary>Release details</summary>
            <dl>
              <dt>Manifest</dt>
              <dd>{active.manifestUrl}</dd>
              <dt>Genesis SHA-256</dt>
              <dd>{active.genesis}</dd>
              <dt>Available builds</dt>
              <dd>{active.platforms.join(", ")}</dd>
              <dt>Trusted public key</dt>
              <dd>{active.publicKey}</dd>
            </dl>
          </details>
        </>
      ) : (
        <p>
          {release.isFetching
            ? "Checking the signature…"
            : local
              ? release.error
                ? "The registry could not be verified. Restart the rehearsal launcher and check its certificate."
                : "No local registry configured. Use Add node to install from a signed URL."
              : "Use Add node to install from a signed manifest and trusted public key."}
        </p>
      )}
      {section === "releases" && active && (
        <Link
          className="fd-button"
          to={selectedProfile ? url("deploy") : base + "deploy?registry=1"}
        >
          {selectedProfile
            ? "Add node to this profile"
            : "Install separate registry node"}
        </Link>
      )}
    </div>
  );
  return (
    <div className="fd">
      <aside>
        <div className="fd-brand">
          <img width="35" height="35" src="/graphene-logo.png" alt="" />
          <div>
            GRPH<small>Foundation</small>
          </div>
        </div>
        <nav aria-label="Foundation">
          {nav
            .filter(
              ([page]) =>
                (page !== "create" || NetworkWizard) &&
                (page !== "websites" || Websites),
            )
            .map(([page, label, Icon]) => (
              <Link
                key={page}
                className={page === "releases" ? "fd-shared-start" : undefined}
                aria-current={
                  (section === "deploy" ? "nodes" : section) === page
                    ? "page"
                    : undefined
                }
                to={page === "create" ? base + "create" : url(page)}
              >
                <Icon />
                {label}
              </Link>
            ))}
        </nav>
      </aside>
      <div className="fd-body">
        <header>
          <label>
            Network{" "}
            <select
              disabled={busy}
              value={network}
              onChange={(e) =>
                navigate(
                  "/foundation/" +
                    e.target.value +
                    "/" +
                    ([
                      "create",
                      "websites",
                      "vault",
                      "releases",
                      "nodes",
                    ].includes(section)
                      ? section
                      : "overview"),
                )
              }
            >
              {Object.entries(networks).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <div className="fd-inline">
            <button
              aria-label="Refresh workspace"
              title="Refresh workspace"
              onClick={() => void refresh()}
            >
              <RefreshCw className={inventory.isFetching ? "fd-spin" : ""} />
            </button>
            <span className="fd-private">
              <LockKeyhole /> Private session
            </span>
          </div>
        </header>
        <main>
          <div className="fd-title">
            <div>
              <h1>
                {section === "create"
                  ? networks[network] + " setup"
                  : titles[section]}
              </h1>
              <p>
                {section === "overview"
                  ? local
                    ? "Practice on this computer before joining a shared network."
                    : networks[network] + " · Manage local and remote nodes."
                  : descriptions[section]}
              </p>
            </div>
            {["overview", "nodes"].includes(section) && (
              <Link className="fd-button primary" to={base + "deploy"}>
                <Plus />
                Add node
              </Link>
            )}
          </div>
          {result && (
            <div
              ref={feedback}
              className={"fd-note " + (result.error ? "warn" : "")}
              role={result.error ? "alert" : "status"}
            >
              {result.text}
              {result.details && (
                <details>
                  <summary>View technical details</summary>
                  <pre>{result.details}</pre>
                </details>
              )}
            </div>
          )}
          {inventory.isLoading ? (
            <p>Reading installations…</p>
          ) : (
            <>
              {NetworkWizard && section === "create" && (
                <NetworkWizard
                  key={network}
                  network={network}
                  vault={!!inventory.data?.vault}
                  refresh={() => void inventory.refetch()}
                />
              )}
              {["overview", "nodes"].includes(section) &&
                !(section === "nodes" && selectedProfile?.nodes) && (
                  <section className="fd-box">
                    <div className="fd-heading">
                      <h2>{networks[network]} profile</h2>
                      <span>{profile.data?.chain}</span>
                    </div>
                    {profile.data?.bootstrap ? (
                      <p>
                        {profile.data.bootstrap.length} signed bootstrap peers ·
                        GRPH v{profile.data.version}
                      </p>
                    ) : profile.data?.digest ? (
                      <>
                        <p>
                          {profile.data.running
                            ? "Running"
                            : profile.data.participant
                              ? "Waiting for founders"
                              : profile.data.expires
                                ? "Stopped"
                                : "Certificates needed"}{" "}
                          · {profile.data.validators.length}{" "}
                          {profile.data.validators.length === 1
                            ? "validator"
                            : "validators"}{" "}
                          · GRPH v{profile.data.version}
                        </p>
                        <p>Founders · {hostLabel(profile.data.remote)}</p>
                        {profile.data.validators.map((v) => (
                          <div className="fd-row" key={v.name}>
                            <Server />
                            <strong className="fd-grow">{v.name}</strong>
                            <span>
                              {v.height
                                ? "Block " + v.height
                                : "RPC " + v.ports.rpc}
                            </span>
                          </div>
                        ))}
                      </>
                    ) : (
                      <p>
                        {participant
                          ? "Connect an independent node using a signed release and the network operator’s public key."
                          : network === "main"
                            ? "Prepare a private Mainnet rehearsal with external signers and signed genesis transactions."
                            : "Choose validators, create a new genesis and generate peer certificates for this profile."}
                      </p>
                    )}
                    {participant ? (
                      <Link
                        className="fd-button"
                        to={url(selectedProfile ? "nodes" : "deploy")}
                      >
                        {selectedProfile ? "Manage nodes" : "Add node"}{" "}
                        <ArrowRight />
                      </Link>
                    ) : (
                      <Link className="fd-button" to={base + "create"}>
                        {profile.data?.digest ? "Manage" : "Set up"}{" "}
                        {networks[network]} <ArrowRight />
                      </Link>
                    )}
                  </section>
                )}
              {section === "overview" &&
                !selectedProfile &&
                !profile.isLoading &&
                nodes.length > 0 && (
                  <>
                    <section className="fd-next">
                      <div>
                        <div className="fd-step">
                          <Activity />
                          Next step{node ? " for " + node.name : ""}
                        </div>
                        <h2>{next.label}</h2>
                        <p>{next.why}</p>
                        {next === steps[1] ? (
                          <button
                            disabled={busy}
                            onClick={() => void run("validate")}
                          >
                            <FileCheck2 />
                            {busy ? "Checking…" : "Validate release"}
                          </button>
                        ) : (
                          <Link className="fd-button" to={url(next.page)}>
                            {next.page === "releases"
                              ? "Review upgrade"
                              : next.page === "vault"
                                ? "Open vault"
                                : next.page === "deploy"
                                  ? "Choose release"
                                  : "Manage node"}
                            <ArrowRight />
                          </Link>
                        )}
                      </div>
                      <svg viewBox="0 0 280 172" aria-hidden="true">
                        <g fill="none" stroke="#69cebd" strokeWidth="1.5">
                          <path
                            d="M4 86 65 51 142 94 218 51 277 85M4 86l78 45 60-37 60 37 75-46"
                            strokeDasharray="4 5"
                          />
                          {[0, 1, 2].map((n) => (
                            <path
                              key={n}
                              transform={"translate(0 " + n * 15 + ")"}
                              d="M91 61l51-29 51 29v12l-51 29-51-29Z M91 61l51 29 51-29M142 90v12"
                              fill={n === 2 ? "#186159" : "#114644"}
                            />
                          ))}
                          {[
                            [4, 86],
                            [65, 51],
                            [218, 51],
                            [277, 85],
                            [82, 131],
                            [202, 131],
                          ].map(([x, y]) => (
                            <circle
                              key={x}
                              cx={x}
                              cy={y}
                              r="4"
                              fill="#98eed0"
                            />
                          ))}
                        </g>
                      </svg>
                    </section>
                    <div className="fd-grid">
                      <div>
                        {table}
                        {registry}
                      </div>
                      <div className="fd-box">
                        <h2>Setup checklist</h2>
                        <p>
                          {node?.name || networks[network]} ·{" "}
                          {steps.filter((s) => s.done).length} of 4 complete
                        </p>
                        {steps.map((s) => (
                          <Link
                            className="fd-row"
                            key={s.label}
                            to={url(
                              s.done && s.page === "deploy" ? "nodes" : s.page,
                            )}
                          >
                            {s.done ? (
                              <Check className="fd-ok" />
                            ) : (
                              <CircleDashed />
                            )}
                            <span className="fd-grow">{s.label}</span>
                            <ChevronRight />
                          </Link>
                        ))}
                        <small>
                          Validate again after reloading. Confirm a live
                          connection in node status.
                        </small>
                      </div>
                    </div>
                  </>
                )}
              {["deploy", "nodes", "overview"].includes(section) &&
                profile.data &&
                (selectedProfile ||
                  (participant &&
                    section === "deploy" &&
                    !(active && search.has("registry")))) && (
                  <ProfileNodes
                    onRemoved={removed}
                    key={network + section}
                    profile={
                      selectedProfile ?? {
                        ...profile.data,
                        participant: true,
                        nodes: [],
                      }
                    }
                    vault={!!inventory.data?.vault}
                    network={network}
                    adding={section === "deploy"}
                    refresh={refresh}
                    onBusy={setBusy}
                  />
                )}
              {section === "deploy" &&
                !selectedProfile &&
                (profile.isLoading ? (
                  <p>Checking selected genesis…</p>
                ) : profile.error ? (
                  <div role="alert" className="fd-note warn">
                    Cannot load the selected profile. Reopen the current
                    Foundation launcher.
                  </div>
                ) : participant &&
                  (!active || !search.has("registry")) ? null : !participant &&
                  (!local || !search.has("registry")) ? (
                  <section className="fd-box">
                    <h2>Set up {networks[network]} first</h2>
                    <p>
                      Create genesis and launch the network before adding a
                      node.
                    </p>
                    <Link className="fd-button primary" to={base + "create"}>
                      Network setup
                    </Link>
                    {local && (
                      <p>
                        <Link to={base + "deploy?registry=1"}>
                          Install a separate Local registry node instead
                        </Link>
                      </p>
                    )}
                  </section>
                ) : (
                  <div className="fd-grid">
                    <div className="fd-box">
                      <h2>New installation</h2>
                      {active && active.platforms.includes(active.native) ? (
                        review ? (
                          <>
                            <p>
                              Install v{active.version} for {active.native} as{" "}
                              <b>{review.name}</b> on this computer. This
                              creates a new {review.role} home and verifies its
                              downloads. The node stays stopped.
                            </p>
                            <div className="fd-inline">
                              <button onClick={() => setReview(null)}>
                                Back
                              </button>
                              <button
                                className="primary"
                                disabled={busy}
                                onClick={() =>
                                  void run("deploy", {
                                    ...review,
                                    manifestUrl: active.manifestUrl,
                                    publicKey: active.publicKey,
                                    sync: "block",
                                  })
                                }
                              >
                                {busy ? "Installing…" : "Confirm installation"}
                              </button>
                            </div>
                          </>
                        ) : (
                          <form
                            onSubmit={(e) => {
                              const values = readForm(e);
                              const name = String(values.name);
                              if (nodes.some((n) => n.name === name)) {
                                setResult({
                                  error: true,
                                  text: "That name is taken. Open Nodes to manage it or use another name.",
                                });
                                return;
                              }
                              setResult(null);
                              setReview({ name, role: String(values.role) });
                            }}
                          >
                            <label>
                              Node name
                              <input
                                name="name"
                                required
                                maxLength={63}
                                pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*"
                                placeholder="validator-02"
                              />
                            </label>
                            <small>
                              Choose a unique name. Existing folders are
                              preserved.
                            </small>
                            <label>
                              What will this node do?
                              <select name="role">
                                <option value="validator">
                                  Validator · sign blocks after approval
                                </option>
                                <option value="sentry">
                                  Sentry · connect validators to peers
                                </option>
                                <option value="rpc">
                                  RPC · serve chain queries
                                </option>
                                <option value="archive">
                                  Archive · keep historical data
                                </option>
                              </select>
                            </label>
                            <p>
                              Block sync replays the chain from genesis. This
                              does not grant voting power.
                            </p>
                            <button className="primary">
                              Review installation
                            </button>
                          </form>
                        )
                      ) : (
                        <p>
                          The quick installer needs a verified build for this
                          computer. For a different registry or server, open
                          advanced tools below.
                        </p>
                      )}
                    </div>
                    {registry}
                  </div>
                ))}
              {section === "nodes" && selectedProfile && nodes.length > 0 && (
                <section className="fd-box">
                  <h2>Other installations</h2>
                  <p>
                    These installations are separate from the selected profile.
                    Their keys and data are preserved.
                  </p>
                  {nodes.map((n) => (
                    <div className="fd-row" key={n.name}>
                      <Server />
                      <span className="fd-grow">{n.name}</span>
                      <span className="fd-pill warn">
                        {n.incomplete
                          ? "Incomplete"
                          : n.genesis === selectedProfile.digest
                            ? "Separate service"
                            : "Different genesis"}
                      </span>
                      <Link
                        className="fd-button"
                        aria-label={"Manage " + n.name}
                        to={
                          base +
                          "nodes?separate=1&node=" +
                          encodeURIComponent(n.name)
                        }
                      >
                        Manage
                      </Link>
                    </div>
                  ))}
                </section>
              )}
              {section === "nodes" &&
                !profile.isLoading &&
                (!selectedProfile || search.has("separate")) && (
                  <>
                    {nodes.length > 0 && table}
                    {node && !node.incomplete && (
                      <div className="fd-box" id="service-controls">
                        <h2>{node.name}</h2>
                        {node.applied && (
                          <p>Applied upgrade plan · {node.applied}</p>
                        )}
                        <p>
                          {node.role} · {networks[network]} · Installed from v
                          {node.version}. Check status for live information.
                        </p>
                        {(!node.consistent || conflict) && (
                          <div className="fd-note warn">
                            Genesis differs from{" "}
                            {node.consistent
                              ? "the active registry"
                              : "the installation record"}
                            . Check the network and preserve the existing home.
                          </div>
                        )}
                        {node.halt && (
                          <p>
                            Upgrade record found for {node.halt.name} at height{" "}
                            {node.halt.height}. Review Releases before starting.
                          </p>
                        )}
                        <div className="fd-actions">
                          {["validate", "status", "identity"].map((a, i) => (
                            <button
                              disabled={busy}
                              key={a}
                              onClick={() => void run(a)}
                            >
                              {
                                [
                                  "Validate release",
                                  "Check status",
                                  "Public identity",
                                ][i]
                              }
                            </button>
                          ))}
                          <NodeLogs
                            key={key}
                            network={network}
                            name={node.name}
                            busy={busy}
                          />
                        </div>
                        <h3>Run this node</h3>
                        {selectedProfile &&
                          node.genesis !== selectedProfile.digest && (
                            <p className="fd-note warn">
                              Different genesis. This service belongs to the
                              registry chain. Use Add node to join the selected
                              profile.
                            </p>
                          )}
                        <p>
                          {local
                            ? "Local uses a loopback peer. You need a running founder, matching peer certificates and separate ports. Installing a validator alone cannot produce blocks."
                            : "Make sure a trusted peer is online and peer TLS files are provisioned on this host."}
                        </p>
                        <div className="fd-actions">
                          {local && !node.tls && (
                            <Link
                              className="fd-button primary"
                              to={url("vault")}
                            >
                              <KeyRound />
                              Prepare credentials
                            </Link>
                          )}
                          {["start", "restart", "stop", "backup"].map(
                            (a, i) => (
                              <button
                                key={a}
                                disabled={busy}
                                onClick={() => setTool(tool === a ? "" : a)}
                              >
                                {
                                  [
                                    "Start",
                                    "Restart",
                                    "Stop",
                                    "Export to file",
                                  ][i]
                                }
                              </button>
                            ),
                          )}
                          <Link className="fd-button" to={url("releases")}>
                            Plan upgrade
                          </Link>
                        </div>
                        {tool === "backup" ? (
                          <form
                            onSubmit={(e) => void run("backup", readForm(e))}
                          >
                            <p>
                              Encrypt a backup for the operator. Keep it outside
                              the node home.
                            </p>
                            <label>
                              New absolute backup path
                              <input name="output" required pattern="/.+" />
                            </label>
                            <label>
                              Recipient GPG fingerprint
                              <input
                                name="recipient"
                                required
                                pattern="([a-fA-F0-9]{40}|[a-fA-F0-9]{64})"
                              />
                            </label>
                            <button disabled={busy}>
                              Create encrypted backup
                            </button>
                          </form>
                        ) : (
                          tool && (
                            <div className="fd-note">
                              {["start", "restart"].includes(tool) &&
                              !node.tls ? (
                                local ? (
                                  <Link to={url("vault")}>
                                    Use Vault to start with a local certificate,
                                    or configure existing peer files in advanced
                                    tools.
                                  </Link>
                                ) : (
                                  "Configure peer certificates in advanced tools before starting."
                                )
                              ) : (
                                <>
                                  <p>
                                    {tool === "stop"
                                      ? "Stopping interrupts service. Check voting power before stopping a validator."
                                      : tool === "restart"
                                        ? "Restarting interrupts service and reuses the saved credentials."
                                        : "This starts the node with its configured peer files. Confirm the peer is online and ports are available."}
                                  </p>
                                  <button
                                    disabled={
                                      busy ||
                                      (tool !== "stop" &&
                                        (!node.consistent || !!node.halt))
                                    }
                                    onClick={() => void run(tool)}
                                  >
                                    Confirm {tool} of {node.name}
                                  </button>
                                </>
                              )}
                            </div>
                          )
                        )}
                        {inventory.data?.vault && (
                          <BackupButton
                            key={node.genesis + node.name}
                            network={network}
                            installation={node}
                            busy={busy}
                            onBusy={setBusy}
                            refresh={refresh}
                          />
                        )}
                        <RemoveData
                          onRemoved={removed}
                          key={node.genesis + node.name}
                          network={network}
                          installation={node}
                          vault={!!inventory.data?.vault}
                          busy={busy}
                          onBusy={setBusy}
                          refresh={async () => {
                            await refresh();
                            setIssued((names) =>
                              names.filter((name) => name !== node.name),
                            );
                          }}
                        />
                      </div>
                    )}
                  </>
                )}
              {section === "releases" && (
                <div className="fd-grid">
                  <div>
                    {registry}
                    {table}
                  </div>
                  <div className="fd-box">
                    <h2>Upgrade an existing node</h2>
                    <p>
                      The active manifest is for fresh installs. Existing nodes
                      upgrade at a scheduled chain halt.
                    </p>
                    {node?.applied && (
                      <p>Applied upgrade plan · {node.applied}</p>
                    )}
                    {node && !node.incomplete ? (
                      <>
                        <label>
                          Target node
                          <select
                            value={node.name}
                            onChange={(e) =>
                              navigate(url("releases", e.target.value))
                            }
                          >
                            {nodes
                              .filter((n) => !n.incomplete)
                              .map((n) => (
                                <option key={n.name}>{n.name}</option>
                              ))}
                          </select>
                        </label>
                        <ol>
                          <li>Back up this node and verify the backup.</li>
                          <li>
                            Wait for the scheduled halt and stop the service.
                          </li>
                          <li>
                            Use the reviewed release.yml and independently
                            approved SHA-256.
                          </li>
                        </ol>
                        {!node.halt ? (
                          <div className="fd-note">
                            Waiting for the on-chain upgrade halt. No changes
                            are needed now.
                          </div>
                        ) : (
                          <form
                            key={node.name}
                            onSubmit={(e) =>
                              void run("upgrade", {
                                ...readForm(e),
                                approveStage: true,
                              })
                            }
                          >
                            <p>
                              Plan {node.halt.name} · height {node.halt.height}
                            </p>
                            <label>
                              Absolute path to release.yml
                              <input name="release" required pattern="/.+" />
                            </label>
                            <label>
                              Trusted SHA-256
                              <input
                                required
                                name="releaseSha256"
                                pattern="[0-9a-fA-F]{64}"
                              />
                            </label>
                            <label className="fd-check">
                              <input type="checkbox" required />I verified the
                              backup and approve this upgrade on{" "}
                              {networks[network]}.
                            </label>
                            <button disabled={busy || !node.consistent}>
                              Apply reviewed upgrade
                            </button>
                          </form>
                        )}
                      </>
                    ) : (
                      <p>Install a node to see its upgrade readiness.</p>
                    )}
                  </div>
                </div>
              )}
              {Websites && section === "websites" && (
                <Websites base={base} exists={!!inventory.data?.vault} />
              )}
              {participant &&
              section === "vault" &&
              search.get("restore") === "network" &&
              profile.data &&
              !selectedProfile ? (
                <RestoreNetwork
                  network={network}
                  data={profile.data}
                  path={"/foundation/profiles/" + network}
                  cancel={() => navigate(base + "vault")}
                  done={() => {
                    void profile.refetch();
                    navigate(base + "nodes");
                  }}
                />
              ) : (
                section === "vault" && (
                  <Vault
                    renderCloudflareConnections={renderCloudflareConnections}
                    setup={participant ? undefined : base + "create"}
                    restoreNetworkUrl={
                      participant
                        ? undefined
                        : (name) =>
                            "/foundation/" + name + "/create?restore=network"
                    }
                    expires={profile.data?.expires}
                    key={network}
                    local={local}
                    node={node}
                    nodes={nodes}
                    select={(name) => navigate(url("vault", name))}
                    exists={!!inventory.data?.vault}
                    refresh={() => void inventory.refetch()}
                    issued={setIssued}
                  />
                )
              )}
              {section === "guide" && (
                <div className="fd-box">
                  <h2>From installation to a working network</h2>
                  {steps.map((s, i) => (
                    <div className="fd-guide" key={s.label}>
                      <h3>
                        {i + 1}. {s.label}
                      </h3>
                      <p>{s.why}</p>
                    </div>
                  ))}
                  {participant ? (
                    <>
                      <h3>For a shared network</h3>
                      <p>
                        Obtain a signed release URL, the trusted public key and
                        peer credentials from the operator. Keep your encrypted
                        Vault backup separate from its passphrase.
                      </p>
                    </>
                  ) : (
                    <>
                      <h3>Run a private network</h3>
                      <p>
                        Use <Link to={base + "create"}>Network setup</Link> to
                        create genesis, issue peer certificates and start
                        validators. Return there to check block heights or stop
                        and restart. Keep your vault backup separate from its
                        passphrase. The Mainnet rehearsal requires separate
                        external signers.
                      </p>
                      <h3>For a shared network</h3>
                      <p>
                        Collect independently signed genesis transactions,
                        review the network profile and prepare shared genesis
                        offline. Start the founder with its original keys.
                        Publish signed release files to reachable HTTPS storage,
                        then distribute the public key separately. The current
                        local registry cannot serve an external participant.
                      </p>
                    </>
                  )}
                  <h3>Who needs a wallet?</h3>
                  <p>
                    The owner signs enrollment and staking in Alchemy Wallet.
                    Validators sign consensus messages without an agent wallet.
                    Keep release and external signer keys separate. You can save
                    file-based validator keys in Vault at removal.
                  </p>
                </div>
              )}
              {(participant
                ? section !== "deploy"
                : !selectedProfile || search.has("separate")) && (
                <details className="fd-advanced">
                  <summary>
                    Advanced tools · remote servers, existing TLS files and
                    enrollment
                  </summary>
                  <p>
                    Use GRPH nodes for a custom signed URL, SSH or cloud
                    deployment, enrollment and recovery. Confirm the target
                    network and name in the panel. Remote nodes use their own
                    files.
                  </p>
                  <NodePanel
                    key={network}
                    foundation
                    network={network}
                    execute={(input) => post("/node-manager", input)}
                  />
                </details>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
