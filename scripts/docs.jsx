import { useRef } from "react";
import styles from "./docs.css";

const topics = [
  {
    id: "deploy", label: "Deploy a node", mode: "Deploy", title: "Install a signed GRPH release",
    steps: [
      ["Choose the network and role", <>Check <b>Network</b> before you install. Give the node a unique name. Choose <b>Validator</b> to sign blocks, <b>Sentry</b> to connect peers, <b>RPC</b> to serve queries or <b>Archive</b> to retain history.</>],
      ["Choose where it runs", <>Select <b>Home · this computer</b>, <b>SSH server</b> or <b>Existing cloud VM</b>. For a remote node, enter the SSH host, user and port. For a VM, also select its provider.</>],
      ["Choose the first sync", <>Use <b>Block sync</b> to replay from genesis, including for a full archive. Choose <b>State sync</b> to restore a recent snapshot. The signed release must include two reachable RPC witnesses and a trusted block height and hash.</>],
      ["Verify and install", <>Enter the <b>Signed release URL</b> and the foundation’s public PEM key obtained independently. Review any stage approval, then select <b>Verify and install</b>. The manager verifies the signature and checksums before creating your node home.</>],
    ],
    note: "Installation leaves the node stopped. Configure peer TLS before starting your first sync.",
  },
  {
    id: "hosts", label: "Prepare a host", mode: "Deploy", title: "Set up a home or remote host",
    steps: [
      ["Prepare the machine", <>Use Linux with a systemd user session or macOS with launchctl. Install Node.js 22 or later, Bash, tar, jq, curl and OpenSSL. Use one node per network on a host with default ports.</>],
      ["Verify remote access", <>For SSH or cloud deployments, verify the host fingerprint through the provider console, pin it in <code>known_hosts</code> and load your SSH key into the agent. Confirm that you can sign in without a prompt.</>],
      ["Select an existing VM", <>The panel supports AWS, Google Cloud, Azure, Hetzner and DigitalOcean. Enter the instance ID to check the host against provider metadata. Creating a VM is a separate step. The <code>grph-provision</code> CLI supports Hetzner and DigitalOcean.</>],
      ["Connect a private home validator", <>For a paired tunnel, enable <b>Use a private home–sentry connection</b> on both hosts. Supply each host’s transport identity and policy paths. The sentry also needs the home Comet node ID and the DNS name on the home certificate. Allow UDP on both hosts.</>],
    ],
    note: "Use absolute paths on the machine that runs the node. Keep private keys there. Mainnet validators also need the socket path for their external consensus signer.",
  },
  {
    id: "monitor", label: "Start and monitor", mode: "Manage", title: "Start the node and check sync",
    steps: [
      ["Identify the installation", <>Choose a recent profile or enter the original network, node name and location. Check the host before taking action. Recent profiles are saved in this browser.</>],
      ["Configure peer TLS", <>Choose <b>Start</b> under <b>Node action</b>. If you haven’t saved TLS paths, select <b>Set peer TLS paths</b>. Enter the network CA, this node’s certificate and its private key paths. Each peer needs a unique certificate valid for client and server use and the host name or IP peers dial.</>],
      ["Start and check progress", <>Select <b>Start</b>, then run <b>Check status</b> twice. Confirm the chain ID, connected peers and increasing height. A synced node reports <code>catching_up: false</code>. An active validator also needs positive <code>voting_power</code>.</>],
      ["Inspect or stop the service", <>Use <b>View logs</b> to investigate errors. <b>Restart</b> interrupts service briefly and applies updated TLS paths. <b>Stop</b> shuts down the service and keeps the node home.</>],
    ],
    note: "If height stalls, check peer reachability, certificate names and the shared CA. For state sync, confirm both witnesses agree on a recent trusted block.",
  },
  {
    id: "enroll", label: "Enroll with Alchemy", mode: "Enroll", title: "Register a validator or sentry",
    steps: [
      ["Prepare Alchemy Wallet", <>Open <a href="http://localhost:5173/" target="_blank" rel="noopener noreferrer">Alchemy Wallet on this computer</a>, select the matching chain and fund the operator account for fees and any bond. For the local pairing setup, the wallet runs on port 5173 and the relay on port 3010.</>],
      ["Read the node identity", <>Select the registration under <b>Staking transaction</b>. Use <b>Read public identity from node</b> before filling in other fields. For mainnet, obtain the validator consensus public key from your external signer.</>],
      ["Review the registration", <>For a validator, check its consensus public key and enter the stake. Only the owner signs the registration. The validator needs no agent wallet. For a sentry, enter the sentry address, capacity, endpoint and registration details. Select <b>Review in Alchemy Wallet</b> and verify the account and chain before signing.</>],
      ["Complete the assignment", <>After registration confirms, the validator owner chooses <b>Apply to a sentry</b> and enters its address. The sentry operator reviews the application ID and approves or rejects it. Check the transaction receipt in Alchemy Wallet. Exchange public transport keys and the validator node ID privately. Pin the peer keys on both hosts and keep the private keys local.</>],
    ],
    note: "Joining the network does not grant voting power. After approval, use Manage → Check status to verify that voting power is positive.",
  },
  {
    id: "upgrade", label: "Back up and upgrade", mode: "Manage", title: "Upgrade at the scheduled halt",
    steps: [
      ["Verify the plan", <>Confirm the network, upgrade plan, halt height and release digest with the foundation. Stage the new daemon and <code>release.yml</code> together on the node host. An active release URL is for fresh installations.</>],
      ["Preserve the node home", <>At the scheduled halt, select <b>Stop</b>. Choose <b>Back up</b>, enter an unused absolute file path and the recipient’s full fingerprint. The host needs GnuPG and the recipient’s public key. Verify the encrypted backup before continuing.</>],
      ["Install the approved upgrade", <>Choose <b>Upgrade</b>. Supply the absolute path to <code>release.yml</code> and its independently verified SHA-256 digest. Check the target network and confirm the operation.</>],
      ["Resume and verify", <>Start the same node home. Use <b>Check status</b> and <b>View logs</b> to confirm blocks advance beyond the halt. If verification fails, keep the backup and investigate the plan, genesis and digest.</>],
    ],
    note: "Never run two signers with the same validator identity. Preserve the last signed height when restoring or replacing a signer.",
  },
  {
    id:"reset", label:"Reset network", mode:"Reset network", title:"Reset one network on this computer",
    steps:[
      ["Retire active deployments first", <>Verify validator exits. Stop local Compose workloads and handle remote servers before removing SSH keys or cloud access. Remote billing continues until resources are retired.</>],
      ["Preview without choosing a node", <>Open <b>Reset network</b> and choose Local, Dev, Test (Staging) or Main (Production). Select <b>Preview cleanup</b> to see local files for that network. Run it in each dashboard to clear both sets of files.</>],
      ["Review keys and files", <>Check every listed directory, including old archives and generated genesis identities. A listed Alchemy recovery file requires separate approval. This action cannot be undone.</>],
      ["Confirm and reload", <>Type the phrase shown for your network, for example <code>RESET DEV PERMANENTLY</code>. Reload the page to start fresh. If the inventory changed, review a new preview.</>],
    ],
    note:"Custom exports, untracked founder homes, external wallets and published copies remain. No remote host is contacted.",
  },
  {
    id: "cleanup", label: "Reset or delete", mode: "Danger zone", title: "Remove managed nodes safely",
    steps: [
      ["Choose the host", <>Select a recent node or enter its location. Reset keeps its keys and signing state. Delete removes its entire installation. Before deleting validator keys, verify the validator has exited the active set on-chain.</>],
      ["Check the scope", <>Delete network covers one network. Factory reset covers all networks. Both start with just the selected host. Include recent hosts only after checking the list. Clearing dashboard credentials and history is optional.</>],
      ["Review every path", <>Select <b>Preview cleanup</b>. Verify each host, service and path. Only dedicated GRPH-managed Hetzner and DigitalOcean machines support VM destruction. Check the ID and IP before acknowledging that the entire VM can be lost.</>],
      ["Confirm once", <>Type the displayed phrase exactly. If anything fails, preview again to see what remains. After a reset, use <b>Manage → Start</b> to replay blocks. For Compose nodes use their own removal controls.</>],
    ],
    note: "The dashboard cannot erase other operators’ copies, published releases, on-chain history or external backups. Check separate signers, DNS and provider snapshots individually.",
  },
];

const foundationRelease = {
  id: "releases", label: "Foundation releases", title: "Prepare a release for operators",
  steps: [
    ["Create genesis once", <>On the foundation machine, use the reviewed operator bundle and a fresh private founder home. Run <code>npm run genesis:grph -- DIR NETWORK OUTPUT</code> from grph-deployment with <code>GRPH_NODE_HOME</code> set. Keep the existing finalized genesis for later releases.</>],
    ["Describe the release", <>List the network, version, finalized genesis, platform archives and bootstrap peers in <code>release.json</code>. For state sync include two RPC witnesses and a recent trusted height and block hash. <a href="/release.example.json" download>Download the example release.json</a> and replace all example values.</>],
    ["Sign offline", <>Set <code>GRPH_RELEASE_KEY</code> to the private Ed25519 PEM file on the signing machine. Run <code>npm run publish:grph -- release.json OUTPUT</code>. Review the staged files before distribution.</>],
    ["Publish the active manifest last", <>Upload the verified objects to your read-only HTTPS registry before replacing the network’s <code>active.json</code>. Give operators that URL and distribute the public PEM through an independent channel.</>],
  ],
  note: "Keep the signing key and founder home off the public server. Publishing a release does not upgrade running nodes.",
};

// Each example appears beside the step it illustrates. The images use disposable demo data.
const examples = {
  reset: {2:["reset",596,"Choose the network to reset. No node or cloud provider is required."]},
  cleanup: { 2: ["cleanup", 803, "Delete one Dev node on this computer. Preview the paths before confirming."] },
  deploy: {
    1: ["deploy", 456, "A Dev validator running on this computer with block sync."],
    4: ["release", 318, "Example URL and public key. Use the values from your foundation."],
  },
  hosts: {
    3: ["host", 374, "An existing Hetzner VM with its SSH host, user and port."],
  },
  monitor: {
    2: ["tls", 519, "Start with peer TLS paths on the node host.", "Start", "start"],
    3: ["status", 536, "Check status for the selected node.", "Check status", "status"],
  },
  enroll: {
    2: ["enroll", 536, "Validator registration with the public identity lookup."],
    4: ["apply", 417, "The sentry address goes into the application before wallet review.", "Apply to a sentry", "applyToSentry"],
  },
  upgrade: {
    2: ["backup", 459, "The backup destination includes a new file name.", "Back up", "backup"],
    3: ["upgrade", 513, "The upgrade form requires the manifest path and trusted digest.", "Upgrade", "upgrade"],
  },
  releases: {
    4: ["release", 318, "Where operators enter your published URL and independently verified public key."],
  },
};

function Example({ example, open }) {
  const [file, height, caption, label, action] = example;
  const src = "/api/node-guide/" + file + ".png";
  return <figure>
    <a className="gr-shot" href={src} target="_blank" rel="noopener noreferrer"
      aria-label={"View full-size screenshot in a new tab. " + caption}>
      <img src={src} width="957" height={height} loading="lazy" alt={caption} />
    </a>
    <figcaption>
      <span>{caption}</span>
      <a href={src} target="_blank" rel="noopener noreferrer">Full size ↗</a>
    </figcaption>
    {action && <button className="gr-shortcut" type="button" onClick={()=>open(action)}>Open {label} form →</button>}
  </figure>;
}

export function NodeDocs({ panelRef, foundation = false, topic, onTopic }) {
  const chapters = foundation ? [...topics, foundationRelease] : topics;
  const chapter = chapters.find(c => c.id === topic) ?? chapters[0];
  const heading = useRef(null);
  const open = action => panelRef.current?.open(chapter.mode, action);
  function link(item, text, menu = false) {
    return <a key={item.id} href={"?topic="+item.id}
      aria-current={menu && item === chapter ? "page" : undefined}
      onClick={event => {
        if (!onTopic || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        onTopic(item.id);
        requestAnimationFrame(() => {
          heading.current?.focus({preventScroll:true});
          if (!menu || heading.current?.getBoundingClientRect().top < 0)
            heading.current?.scrollIntoView({block:"start"});
        });
      }}>{text}</a>;
  }
  const next = chapters[chapters.indexOf(chapter)+1];
  return <section className="gr-guide" aria-label="Node management guide">
    <style>{styles}</style>
    <div className="gr-topics" role="group" aria-label="Guide topics">
      {chapters.map((item, i) => link(item, <><span>{String(i+1).padStart(2,"0")}</span>{item.label}</>, true))}
    </div>
    <article aria-labelledby="gr-heading">
      <div className="gr-heading">
        <h2 id="gr-heading" ref={heading} tabIndex={-1}>{chapter.title}</h2>
        {chapter.mode && <button type="button" onClick={()=>open()}>
          Open {chapter.mode} <span aria-hidden="true">↗</span>
        </button>}
      </div>
      <ol>{chapter.steps.map(([title, body], i) => {
        const example = examples[chapter.id]?.[i+1];
        return <li key={title}>
          <h3>{title}</h3><p>{body}</p>
          {example && <Example example={example} open={open}/>}
        </li>;
      })}</ol>
      <p className="gr-note">{chapter.note}</p>
      <div className="gr-related">
        {chapter.id === "deploy" || chapter.id === "enroll"
          ? link(topics[2], "Start and monitor →")
          : link(topics[0], "← Deploy a node")}
        {next && link(next, next.label+" →")}
      </div>
    </article>
  </section>;
}
