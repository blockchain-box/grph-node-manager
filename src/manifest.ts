import { createHash, createPublicKey, verify } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export type Artifact = { url: string; sha256: string };
export type Manifest = {
  schema: 1;
  network: string;
  version: string;
  artifacts: Record<string, Artifact>;
  genesis: Artifact;
  peers: string[];
  stateSync?: { rpcServers: string[]; trustHeight: number; trustHash: string };
};

const digest = /^[a-f0-9]{64}$/i;

export function verifyManifest(envelope: unknown, pem: string, network: string): Manifest {
  if (typeof pem !== 'string' || !pem.trim().startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('Provide the trusted foundation public key independently');
  }
  const key = createPublicKey(pem);
  const { payload, signature } = envelope as Record<string, string>;
  const data = Buffer.from(payload, 'base64');
  if (key.asymmetricKeyType !== 'ed25519' ||
      !verify(null, data, key, Buffer.from(signature, 'base64'))) {
    throw new Error('Invalid foundation signature');
  }
  const m: Manifest = JSON.parse(data.toString('utf8'));
  if (m.schema !== 1 || m.network !== network || typeof m.version !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,100}$/.test(m.version)) {
    throw new Error('Invalid release version, network or schema');
  }
  if (!Array.isArray(m.peers) || !m.peers.length ||
      !m.peers.every(p => /^[a-f0-9]{40}@[^,\s]+:\d{1,5}$/i.test(p))) {
    throw new Error('Release requires bootstrap peers');
  }
  return m;
}

async function download(url: URL, timeout: number) {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) || url.username || url.password) {
    throw new Error('Expected HTTPS or loopback HTTP URL without credentials');
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Release download failed HTTP ' + response.status);
  return response.body;
}

export async function fetchManifest(url: string, pem: string, network: string) {
  const stream = await download(new URL(url), 30000);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Release manifest too large');
    chunks.push(chunk);
  }
  return verifyManifest(JSON.parse(Buffer.concat(chunks).toString('utf8')), pem, network);
}

export async function fetchArtifact(base: string, artifact: Artifact, output: string) {
  if (!artifact?.url || !digest.test(artifact.sha256)) throw new Error('Invalid release artifact');
  const hash = createHash('sha256');
  const stream = await download(new URL(artifact.url, base), 600000);
  await pipeline(async function* () {
    for await (const chunk of stream) {
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(output, { flags: 'wx', mode: 0o600 }));
  if (hash.digest('hex') !== artifact.sha256.toLowerCase()) {
    throw new Error('Release checksum mismatch');
  }
}

export function trustEnvironment(m: Manifest) {
  const s = m.stateSync;
  if (!s || !Array.isArray(s.rpcServers) || new Set(s.rpcServers).size < 2 ||
      !s.rpcServers.every(url => /^https?:\/\/[^,\s]+$/.test(url)) ||
      !Number.isSafeInteger(s.trustHeight) || s.trustHeight <= 0 || !digest.test(s.trustHash)) {
    throw new Error('State sync requires two RPC servers, trusted height and block hash');
  }
  return {
    GRPH_SYNC_RPC_SERVERS: s.rpcServers.join(','),
    GRPH_SYNC_TRUST_HEIGHT: String(s.trustHeight),
    GRPH_SYNC_TRUST_HASH: s.trustHash,
  };
}
