import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { installedProfile, runNode, verifyManifest, trustEnvironment } from '../dist/index.js';

const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'pem', type: 'spki' });
const manifest = {
  schema: 1, version: 'v1.0.0', network: 'local', peers: ['a'.repeat(40) + '@127.0.0.1:26656'],
  stateSync: { trustHash: 'a'.repeat(64), trustHeight: 100, rpcServers: ['https://one.test', 'https://two.test'] },
};
function envelope(m) {
  const data = Buffer.from(JSON.stringify(m));
  return { payload: data.toString('base64'), signature: sign(null, data, keys.privateKey).toString('base64') };
}
test('checks detached signature, network and state sync inputs', () => {
  const signed = envelope(manifest);
  assert.deepEqual(verifyManifest(signed, publicKey, 'local'), manifest);
  assert.throws(() => verifyManifest(signed, publicKey, 'main'), /network/);
  assert.throws(() => verifyManifest({ ...signed, payload: 'AAAA' }, publicKey, 'local'), /signature/);
  assert.equal(trustEnvironment(manifest).GRPH_SYNC_TRUST_HEIGHT, '100');
  assert.throws(() => trustEnvironment({}), /State sync/);
});

test('rejects invalid names and missing signer before fetching', async () => {
  await assert.rejects(runNode({ action: 'start', network: 'dev', name: '../outside' }), /Invalid/);
  const root = await mkdtemp(join(tmpdir(), 'signer-'));
  try {
    await assert.rejects(runNode({ root, action: 'deploy', network: 'main', name: 'one', role: 'validator',
      sync: 'block', manifestUrl: 'https://invalid.test', publicKey }), /signer/);
  } finally { await rm(root, { recursive: true }); }
});

async function hash(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'manager-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = { '/genesis.json': process.env.TEST_GENESIS || join(root, 'genesis.json'),
    '/operator.tgz': process.env.TEST_ARCHIVE || join(root, 'operator.tgz') };
  if (!process.env.TEST_GENESIS) await writeFile(files['/genesis.json'], '{}');
  if (!process.env.TEST_ARCHIVE) {
    await mkdir(join(root, 'grph/bin'), { recursive: true });
    await mkdir(join(root, 'grph/scripts'));
    for (const name of ['grphd', 'grph-network', 'grph-p2p']) {
      await writeFile(join(root, 'grph/bin', name), '#!/bin/sh\nexit 0', { mode: 0o700 });
    }
    await writeFile(join(root, 'grph/scripts/operate.sh'), `#!/bin/sh
set -eu
case "$1" in
  sync) [ "$GRPH_SYNC_TRUST_HEIGHT" = 100 ] ;;
  join) true ;;
  status)
    test -s "$GRPH_GENESIS"
    test -n "$GRPH_GENESIS_SHA256"
    case "$NODE" in
      private) test "$GRPH_ENDPOINT" = home && test -z "$(printenv GRPH_PEERS)" || exit 1 ;;
      proxy)
        test "$GRPH_ENDPOINT" = sentry && test -n "$GRPH_HOME_COMET_ID" && test -n "$GRPH_PEERS" || exit 1
        test "$GRPH_TUNNEL_TLS_NAME" = home.example
        test -f "$GRPH_PEER_CA" && test -f "$GRPH_PEER_CERT" && test -f "$GRPH_PEER_KEY" || exit 1
        test -f "$GRPH_RPC_KEY" && test -f "$GRPH_RPC_CERT" || exit 1
        ;;
      *) test -n "$GRPH_PEERS" ;;
    esac
    echo offline; exit 0 ;;
  *) exit 1 ;;
esac
mkdir -p "$GRPH_NODE_HOME/config"
cp "$GRPH_GENESIS" "$GRPH_NODE_HOME/config/genesis.json"
`, { mode: 0o700 });
    await promisify(execFile)('tar', ['-czf', files['/operator.tgz'], '-C', root, 'grph']);
  }
  const platform = process.platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch);
  const data = { ...manifest,
    genesis: { url: 'genesis.json', sha256: await hash(files['/genesis.json']) },
    artifacts: { [platform]: { url: 'operator.tgz', sha256: await hash(files['/operator.tgz']) } } };
  const server = createServer((req, res) => {
    if (files[req.url]) createReadStream(files[req.url]).pipe(res);
    else res.end(JSON.stringify(envelope(data)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const manifestUrl = 'http://127.0.0.1:' + server.address().port + '/release';
  return { data, request: { root, manifestUrl, publicKey, name: 'one', action: 'deploy', role: 'validator', network: 'local', sync: 'block' } };
}

test('reserves identity, verifies downloads and manages installed roles without registry access', async t => {
  const { data, request } = await fixture(t);
  const sha = data.genesis.sha256;
  data.genesis.sha256 = 'f'.repeat(64);
  await assert.rejects(runNode(request), /checksum/);
  data.genesis.sha256 = sha;
  await runNode(request);
  assert.equal((await installedProfile("local","one",request.root)).role,"validator");
  await assert.rejects(runNode(request), /already installed.*Manage/);
  assert.equal(await installedProfile("local","partial",request.root),null);
  await mkdir(join(request.root,"local","partial"));
  await assert.rejects(runNode({...request,name:"partial"}), /incomplete or unreadable/);
  const offline = { network: request.network, root: request.root, name: request.name };
  if (process.env.TEST_ARCHIVE) {
    const identity = JSON.parse((await runNode({ ...offline, action: 'identity' })).stdout);
    assert.match(identity.nodeId, /^[0-9a-f]{40}$/i);
    assert.ok(identity.consensusPublicKey);
  } else {
    assert.equal((await runNode({ ...offline, action: 'status' })).stdout.trim(), 'offline');
    await assert.rejects(runNode({ ...offline, action: 'start' }), /peer TLS CA/);
    await assert.rejects(runNode({ ...offline, action: 'restart', peerTls: { ca: 'relative.pem' } }), /absolute target/);
    await runNode({ ...request, name: 'two', sync: 'state' });
    const identity = join(request.root, 'identity.json');
    const policy = join(request.root, 'peer.yml');
    await writeFile(identity, '{}');
    await writeFile(policy, 'allowed_peer: test');
    const home = { endpoint: 'home', identity, policy };
    const sentry = { endpoint: 'sentry', identity, policy };
    await assert.rejects(runNode({ ...request, role: 'rpc', transport: home }), /role disagree/);
    await assert.rejects(runNode({ ...request, role: 'sentry', transport: sentry }), /Comet node ID/);
    await runNode({ ...request, name: 'private', transport: home });
    const proxy = { ...request, name: 'proxy', role: 'sentry', transport: { ...sentry, homeNodeId: '1'.repeat(40) } };
    const peerTls = { ca: policy, cert: policy, key: identity };
    await assert.rejects(runNode({ ...proxy, peerTls }), /certificate DNS name/);
    await runNode({ ...proxy, peerTls: { ...peerTls, tunnelTlsName: 'home.example' }, rpcTls: { cert: policy, key: identity } });
    for (const name of ['private', 'proxy']) await runNode({ ...offline, name, action: 'status' });
  }
});

test('macOS starts services inside the writable operator directory', {skip: process.platform !== 'darwin'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'operator space-'));
  const name = 'wd-' + process.pid;
  const dir = join(root, 'local', name);
  const operator = join(dir, 'operator');
  const script = join(operator, 'scripts/operate.sh');
  await mkdir(join(operator, 'scripts'), {recursive:true});
  await mkdir(join(dir, 'home/config'), {recursive:true});
  await writeFile(join(dir,'home/config/genesis.json'), '{}');
  await writeFile(script, '#!/bin/sh\nset -eu\nmkdir data\ntouch data/started\nexec sleep 30\n', {mode:0o700});
  await writeFile(join(dir, 'node.json'), JSON.stringify({network:'local',name,role:'rpc',peers:[],peerTls:{ca:script,cert:script,key:script}}));
  const service = action => runNode({root,name,network:'local',action});
  t.after(async () => {
    await service('stop').catch(()=>{});
    await rm(root,{recursive:true,force:true});
  });
  await service('start');
  const {access} = await import('node:fs/promises');
  for(let i=0;i<60;i++){
    if(await access(join(operator,'data/started')).then(()=>true,()=>false))return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.fail('service failed to create data in its operator directory');
});
