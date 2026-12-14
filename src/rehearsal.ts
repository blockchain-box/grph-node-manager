import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installedProfile } from './manager.js';
import { fetchManifest } from './manifest.js';

// Only the operator's process can select the trust directory. Never accept a URL or path from a request.
export async function localRehearsal(directory = process.env.GRPH_LOCAL_REGISTRY, name?: 'foundation-local' | 'participant-local') {
  if (!directory) return { error: 'Start this console with the local registry launcher to use the rehearsal release.' };
  if (name) {
    try {
      const installed = await installedProfile('local', name);
      if (installed) return { installed: true, ...installed };
    } catch (error) {
      return {error: error instanceof Error ? error.message : 'Cannot inspect local installation.'};
    }
  }
  const manifestUrl = 'https://127.0.0.1:8443/local/active.json';
  try {
    const publicKey = (await readFile(join(directory, 'local.pub'), 'utf8')).trim();
    if (!/^-----BEGIN PUBLIC KEY-----\s+[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----$/.test(publicKey))
      throw Error('Invalid public key');
    const manifest = await fetchManifest(manifestUrl, publicKey, 'local');
    const platform = process.platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch);
    if (!manifest.artifacts?.[platform]) return {error: 'No local archive for ' + platform};
    for (const [ref, ext] of [[manifest.genesis,'.json'],[manifest.artifacts[platform],'.tar.gz']] as const) {
      if (!/^[a-f0-9]{64}$/.test(ref?.sha256) || ref.url !== ref.sha256 + ext) throw Error('Invalid object');
    }
    return { installed: false, manifestUrl, publicKey, version: manifest.version, platform };
  } catch {
    return {error: 'Cannot verify the local release. Check that the registry is running and restart this console with its matching certificate and public key.'};
  }
}
