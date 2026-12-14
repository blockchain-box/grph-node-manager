import { execFile } from 'node:child_process';
import { access, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { fetchArtifact, fetchManifest, trustEnvironment } from './manifest.js';
import { executeTarget, type DeploymentTarget } from './targets.js';

const exec = promisify(execFile);
const networks = ['local', 'dev', 'test', 'main'] as const;
const roles = ['validator', 'sentry', 'rpc', 'archive'] as const;
const actions = ['deploy', 'identity', 'start', 'stop', 'restart', 'logs', 'status', 'validate', 'backup', 'upgrade'] as const;
type TlsFiles = { cert: string; key: string };
type TlsSettings = {
  peerTls?: TlsFiles & { ca: string; tunnelTlsName?: string };
  rpcTls?: TlsFiles;
  walletRpc?: 'standalone' | 'gateway' | 'both' | 'off';
};
export type NodeRequest = TlsSettings & {
  network: typeof networks[number];
  name: string;
  action: typeof actions[number];
  role?: typeof roles[number];
  target?: DeploymentTarget;
  root?: string;
  sync?: 'block' | 'state';
  manifestUrl?: string;
  publicKey?: string;
  signerSocket?: string;
  transport?: { endpoint: 'home' | 'sentry'; identity: string; policy: string; homeNodeId?: string };
  approveStage?: boolean;
  output?: string;
  recipient?: string;
  release?: string;
  releaseSha256?: string;
};
type Installed = TlsSettings & Pick<NodeRequest, 'network' | 'name' | 'role' | 'signerSocket' | 'sync' | 'transport'> & {
  version: string;
  genesisSha256: string;
  peers: string[];
};
export type NodeResult = { stdout: string; stderr: string };

export function runNode({ target = { type: 'local' }, ...request }: NodeRequest): Promise<NodeResult> {
  return executeTarget(target, request, localExecute);
}

function environment(dir: string, node: Installed): NodeJS.ProcessEnv {
  const bundle = join(dir, 'operator');
  // Do not leak dashboard credentials, shell startup hooks or inherited launcher overrides.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: homedir(), NETWORK: node.network, ROLE: node.role, NODE: node.name,
    GRPH_NODE_HOME: join(dir, 'home'), GRPH_MANAGER: join(bundle, 'bin/grph-network'),
    GRPHD: join(bundle, 'bin/grphd'), GRPH_REGISTRY: join(bundle, 'config.yml'),
  };
  if (node.signerSocket) env.GRPH_SIGNER_SOCKET = node.signerSocket;
  if (node.peerTls) {
    env.GRPH_PEER_CA = node.peerTls.ca;
    env.GRPH_PEER_CERT = node.peerTls.cert;
    env.GRPH_PEER_KEY = node.peerTls.key;
    if (node.peerTls.tunnelTlsName) env.GRPH_TUNNEL_TLS_NAME = node.peerTls.tunnelTlsName;
  }
  if (node.walletRpc) {
    env.GRPH_RPC_TLS_LISTEN = ['off', 'standalone'].includes(node.walletRpc) ? 'off' : '';
    env.GRPH_SOLANA_RPC_LISTEN = ['both', 'standalone'].includes(node.walletRpc) ? 'auto' : 'off';
  }
  if (node.rpcTls) {
    env.GRPH_RPC_CERT = node.rpcTls.cert;
    env.GRPH_RPC_KEY = node.rpcTls.key;
  }
  env.GRPH_GENESIS = join(dir, 'genesis.json');
  env.GRPH_GENESIS_SHA256 = node.genesisSha256;
  // p2p-node.sh limits the home endpoint to the paired sentry. Never override its empty peer list.
  if (node.transport?.endpoint !== 'home') env.GRPH_PEERS = node.peers.join(',');
  if (node.transport) {
    env.GRPH_ENDPOINT = node.transport.endpoint;
    env.GRPH_TUNNEL_IDENTITY = node.transport.identity;
    env.GRPH_TUNNEL_POLICY = node.transport.policy;
    if (node.transport.endpoint === 'sentry') env.GRPH_HOME_COMET_ID = node.transport.homeNodeId;
  }
  for (const key of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG', 'USER']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

// Only paths cross the management interface. Certificates and keys stay on the node.
async function validateTls(settings: TlsSettings, sentryTunnel: boolean, starting: boolean): Promise<TlsSettings> {
  const { peerTls, rpcTls } = settings;
  if (starting && !peerTls) throw new Error('Provide peer TLS CA, certificate and key paths on this host before starting a joined node');
  const result: TlsSettings = {};
  if (peerTls) {
    const { ca, cert, key, tunnelTlsName } = peerTls;
    if (sentryTunnel && !tunnelTlsName) throw new Error('Provide the home certificate DNS name for the sentry tunnel');
    if (tunnelTlsName !== undefined && (typeof tunnelTlsName !== 'string' || tunnelTlsName.length > 253 ||
        !tunnelTlsName.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) {
      throw new Error('Invalid home certificate DNS name');
    }
    result.peerTls = { ca, cert, key, tunnelTlsName };
  }
  if (rpcTls) result.rpcTls = { cert: rpcTls.cert, key: rpcTls.key };
  for (const [label, files] of Object.entries(result)) {
    for (const [field, path] of Object.entries(files)) {
      if (field === 'tunnelTlsName') continue;
      if (typeof path !== 'string' || !isAbsolute(path) || /[\r\n\0]/.test(path)) {
        throw new Error('Provide an absolute target file path for ' + label + '.' + field);
      }
      if (!(await stat(path)).isFile()) throw new Error('Expected a file for ' + label + '.' + field);
      await access(path, 4);
    }
  }
  return result;
}

async function validateTransport({ role, transport }: NodeRequest) {
  if (!transport) return;
  const { endpoint, identity, policy, homeNodeId } = transport;
  if (!((endpoint === 'home' && role === 'validator') || (endpoint === 'sentry' && role === 'sentry'))) {
    throw new Error('Private endpoint and node role disagree');
  }
  if (endpoint === 'sentry' && !/^[a-f0-9]{40}$/i.test(homeNodeId ?? '')) {
    throw new Error('Paired sentry requires the home Comet node ID');
  }
  if (typeof identity !== 'string' || typeof policy !== 'string' ||
      !isAbsolute(identity) || !isAbsolute(policy) || !policy.endsWith('.yml')) {
    throw new Error('Use absolute paths to the transport identity and .yml policy on the target');
  }
  await Promise.all([access(identity, 4), access(policy, 4)]);
  return { endpoint, identity, policy, homeNodeId };
}

async function operate(dir: string, action: string, env: NodeJS.ProcessEnv) {
  const cwd = join(dir, 'operator');
  return exec(join(cwd, 'scripts/operate.sh'), [action], { cwd, env, timeout: 600000 });
}

async function install(dir: string, request: NodeRequest): Promise<NodeResult> {
  const { network, name, role, sync, signerSocket, manifestUrl, publicKey } = request;
  if (!role || !roles.includes(role) || !manifestUrl || !publicKey || (sync !== 'state' && sync !== 'block')) {
    throw new Error('Provide role, sync mode, release URL and trusted public key');
  }
  if (network === 'main' && role === 'validator') {
    if (!signerSocket || !isAbsolute(signerSocket)) throw new Error('Main validator requires an absolute signer socket');
  } else if (signerSocket) throw new Error('External signer only supported on main validators');
  const transport = await validateTransport(request);
  const tls = await validateTls(request, transport?.endpoint === 'sentry', false);
  if (await installedProfile(network, name, request.root))
    throw Error('Node ' + name + ' is already installed on ' + network + '. Open Manage or choose another name. Nothing was overwritten.');
  const manifest = await fetchManifest(manifestUrl, publicKey, network);
  const platform = process.platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch);
  const artifact = manifest.artifacts[platform];
  if (!artifact) throw new Error('Missing GRPH binary release for ' + platform);
  const node = { network, name, role, sync, signerSocket, transport, ...tls, version: manifest.version,
    peers: manifest.peers, genesisSha256: manifest.genesis.sha256 };
  const env = environment(dir, node);
  const genesis = join(dir, 'genesis.json');
  const archive = join(dir, 'operator.tar.gz');
  const bundle = join(dir, 'operator');
  Object.assign(env, {
    // The operator's join and sync launchers require peers during initialization.
    GRPH_PEERS: manifest.peers.join(','),
    ...(sync === 'state' ? trustEnvironment(manifest) : {}),
  });
  if (request.approveStage === true) env.GRPH_APPROVE_STAGE = network;

  // Exclusive creation reserves the name. Never overwrite an existing identity.
  await mkdir(dir, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
    throw Error('The node name ' + name + ' is already in use on ' + network + '. Open Manage or choose another name. Nothing was overwritten.');
  });
  try {
    await fetchArtifact(manifestUrl, manifest.genesis, genesis);
    await fetchArtifact(manifestUrl, artifact, archive);
    await mkdir(bundle, { mode: 0o700 });
    // The operator workflow wraps Linux builds in grph/. Standalone releases may be flat.
    const { stdout } = await exec('tar', ['-tzf', archive], { env });
    const files = stdout.trim().split('\n');
    const strip = files.includes('grph/bin/grphd') ? ['--strip-components', '1'] : [];
    await exec('tar', ['-xzf', archive, '-C', bundle, ...strip], { env });
    await rm(archive);
    for (const file of ['bin/grphd', 'bin/grph-network', 'bin/grph-p2p', 'scripts/operate.sh']) {
      await access(join(bundle, file), 1);
    }
    await writeFile(join(dir, 'node.json'), JSON.stringify(node), { mode: 0o600 });
    const result = await operate(dir, sync === 'state' ? 'sync' : 'join', env);
    return { stdout: JSON.stringify({ network, name, role, sync, version: node.version }), stderr: result.stderr };
  } catch (error) {
    await rm(dir, { force: true, recursive: true });
    throw error;
  }
}

async function macService(dir: string, action: string, env: NodeJS.ProcessEnv) {
  const label = 'net.grph.' + env.NETWORK + '.' + env.NODE;
  const log = join(dir, 'node.log');
  if (action === 'logs') return exec('tail', ['-n', '100', log], { env });
  if (action === 'stop' || action === 'restart') {
    const stopped = await exec('launchctl', ['remove', label], { env });
    if (action === 'stop') return stopped;
  }
  return exec('launchctl', ['submit', '-l', label, '-o', log, '-e', log, '--', '/usr/bin/env', '-C', join(dir, 'operator'),
    ...Object.entries(env).map(([k, v]) => k + '=' + v), join(dir, 'operator/scripts/operate.sh'), 'serve'], { env });
}

// A reserved directory may be a partial install. Only offer Manage for a matching profile.
export async function installedProfile(network: string, name: string, root = join(homedir(), '.grph-nodes')) {
  if (!networks.some(n => n === network) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(name))
    throw Error('Invalid node profile');
  const dir = join(root, network, name);
  const entry = await lstat(dir).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!entry) return null;
  try {
    if (!entry.isDirectory()) throw Error();
    const node: Installed = JSON.parse(await readFile(join(dir, 'node.json'), 'utf8'));
    if (node.name !== name || node.network !== network || !node.role || !roles.includes(node.role) ||
        typeof node.version !== 'string' || !node.version) throw Error();
    await access(join(dir, 'home/config/genesis.json'));
    await access(join(dir, 'operator/scripts/operate.sh'), 1);
    return {role: node.role, version: node.version};
  } catch {
    throw Error('The name ' + name + ' is reserved on ' + network + ' but the installation is incomplete or unreadable. Check the existing files or choose a different name. Nothing was overwritten.');
  }
}

export async function localExecute(request: NodeRequest): Promise<NodeResult> {
  const { name, network, action, root = join(homedir(), '.grph-nodes') } = request;
  if (!networks.includes(network) || !actions.includes(action) || !isAbsolute(root) ||
      typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(name)) {
    throw new Error('Invalid network, action, root or node name');
  }
  const dir = join(root, network, name);
  if (action === 'deploy') {
    await mkdir(join(root, network), { recursive: true, mode: 0o700 });
    return install(dir, request);
  }
  const node: Installed = JSON.parse(await readFile(join(dir, 'node.json'), 'utf8'));
  if (node.name !== name || node.network !== network || !node.role || !roles.includes(node.role)) {
    throw new Error('Installed node identity mismatch');
  }
  await access(join(dir, 'home/config/genesis.json'));
  let changed = false;
  if (action === 'start' || action === 'restart') {
    const tls = await validateTls({
      peerTls: request.peerTls ?? node.peerTls,
      rpcTls: request.rpcTls ?? node.rpcTls,
    }, node.transport?.endpoint === 'sentry', true);
    const mode = request.walletRpc ?? node.walletRpc;
    if (mode !== undefined) {
      if (!['rpc','archive'].includes(node.role) || !['standalone','gateway','both','off'].includes(mode))
        throw Error('Choose a supported wallet RPC option for an RPC or archive node.');
      if (mode === 'standalone' || mode === 'both') {
        const env = environment(dir, node);
        const {stdout} = await exec(env.GRPHD!, ['start','--help'], {env, timeout:15000});
        const script = await readFile(join(dir,'operator/scripts/network-node.sh'),'utf8');
        if (!stdout.includes('--grph.solana-rpc-listen') || !script.includes('GRPH_SOLANA_RPC_LISTEN'))
          throw Error('Install a GRPH operator release supporting standalone Solana RPC before enabling it.');
      }
      tls.walletRpc=mode;
    }
    if (JSON.stringify({ ...node, ...tls }) !== JSON.stringify(node)) {
      Object.assign(node, tls);
      const tmp = join(dir, '.node-' + randomUUID());
      await writeFile(tmp, JSON.stringify(node), { flag: 'wx', mode: 0o600 });
      await rename(tmp, join(dir, 'node.json'));
      changed = true;
    }
  }
  const env = environment(dir, node);
  if (action === 'identity') {
    const home = join(dir, 'home');
    const { stdout } = await exec(join(dir, 'operator/bin/grphd'), ['comet', 'show-node-id', '--home', home], { env, cwd: home });
    const nodeId = stdout.trim();
    if (!/^[a-f0-9]{40}$/i.test(nodeId)) throw new Error('Invalid Comet node ID');
    // Main validators must obtain the real consensus key directly from their external signer.
    const consensusPublicKey = network === 'main' || node.role !== 'validator'
      ? null
      : JSON.parse(await readFile(join(home, 'config/priv_validator_key.json'), 'utf8')).pub_key.value;
    return { stdout: JSON.stringify({ nodeId, consensusPublicKey }), stderr: '' };
  }
  if (['start', 'stop', 'restart', 'logs'].includes(action) && process.platform === 'darwin') {
    return macService(dir, action, env);
  }
  // Restarting an existing transient systemd unit would retain its previous environment.
  if (action === 'restart' && changed) {
    await operate(dir, 'stop', env);
    return operate(dir, 'start', env);
  }
  if (action === 'logs') {
    return exec('journalctl', ['--user', '-u', 'grph-' + network + '-' + name, '-n', '100', '--no-pager'], { env });
  }
  if (action === 'backup') {
    if (!request.output || !isAbsolute(request.output) || !request.recipient || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(request.recipient)) {
      throw new Error('Provide absolute backup path and recipient fingerprint');
    }
    env.OUTPUT = request.output;
    env.RECIPIENT = request.recipient;
  }
  if (action === 'upgrade') {
    if (!request.release || !isAbsolute(request.release) || !/^[a-f0-9]{64}$/i.test(request.releaseSha256 ?? '')) {
      throw new Error('Provide absolute release.yml path and trusted SHA-256');
    }
    env.RELEASE = request.release;
    env.RELEASE_SHA256 = request.releaseSha256;
    if (request.approveStage === true) env.GRPH_APPROVE_STAGE = network;
  }
  return operate(dir, action, env);
}
