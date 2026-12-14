import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import type { DeploymentTarget } from './targets.js';

const providers = {
  hetzner: { url: 'https://api.hetzner.cloud/v1/servers', env: 'HCLOUD_TOKEN', image: 'ubuntu-24.04' },
  digitalocean: { url: 'https://api.digitalocean.com/v2/droplets', env: 'DIGITALOCEAN_TOKEN', image: 'ubuntu-24-04-x64' },
};

export interface ProvisionRequest {
  provider: keyof typeof providers;
  name: string;
  region: string;
  size: string;
  sshKeyId: number;
  nodeVersion: string;
  nodeSha256: string;
}

// The provider injects the selected account key. No API credentials, private
// keys, wallet material or deployment configuration are passed to cloud-init.
function bootstrap({nodeVersion, nodeSha256}: ProvisionRequest) {
  return `#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=3 update
apt-get -o Acquire::Retries=3 install -y ca-certificates curl xz-utils jq make openssl gnupg dbus-user-session libpam-systemd
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) exit 1 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
curl --proto '=https' --retry 3 -fsS "https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-linux-$arch.tar.xz" -o node.tar.xz
echo '${nodeSha256}  node.tar.xz' | sha256sum --check
tar -xJf node.tar.xz --strip-components=2 -C /usr/local/bin "node-v${nodeVersion}-linux-$arch/bin/node"
/usr/local/bin/node --version
test -s /root/.ssh/authorized_keys
useradd --create-home --shell /bin/bash grph
install -d -m 700 -o grph -g grph /home/grph/.ssh
install -m 600 -o grph -g grph /root/.ssh/authorized_keys /home/grph/.ssh/authorized_keys
loginctl enable-linger grph
systemctl start "user@$(id -u grph).service"
touch /var/lib/grph-host-ready
`;
}

function providerFor(provider: string) {
  if (provider !== 'digitalocean' && provider !== 'hetzner') throw Error('Unsupported provisioning provider');
  return providers[provider];
}

export function preview(spec: ProvisionRequest) {
  const {provider, name, size, region, sshKeyId, nodeVersion, nodeSha256} = spec;
  const {image, url} = providerFor(provider);
  const slug = (s: string) => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(s);
  if (!slug(name) || !slug(size) || !slug(region) || !Number.isSafeInteger(sshKeyId) || sshKeyId <= 0)
    throw Error('Expected lowercase name, size, region and positive numeric SSH key ID');
  if (typeof nodeVersion !== 'string' || !/^24\.\d+\.\d+$/.test(nodeVersion) ||
      typeof nodeSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(nodeSha256))
    throw Error('Pin a Node 24 version and its Linux tar.xz SHA-256 for the VM architecture');
  const common = {name, image, ssh_keys: [sshKeyId], user_data: bootstrap(spec)};
  const body = provider === 'hetzner'
    ? {...common, server_type: size, location: region, labels: {'grph-managed': 'true'}}
    : {...common, size, region, tags: ['grph-managed']};
  const approval = createHash('sha256').update(JSON.stringify({url,body})).digest('hex');
  return {provider, url, body, approval, warning: 'Creating this VM incurs provider charges until you remove it.'};
}

type Options = {approval?: string; instanceId?: string; token?: string; request?: typeof fetch};
type Instance = {id: number; name: string; public_net?: {ipv4?: {ip: string}};
  networks?: {v4?: {type:string; ip_address:string}[]}};

// Creation is deliberately never retried. Resume the read-only lookup by ID.
export async function provision(spec: ProvisionRequest, options: Options = {}) {
  const plan = preview(spec);
  const {provider, name} = spec;
  const {instanceId, approval, request = fetch} = options;
  if (instanceId === undefined && approval === undefined) return plan;
  if (instanceId !== undefined) {
    if (approval !== undefined || typeof instanceId !== 'string' || !/^[1-9]\d*$/.test(instanceId))
      throw Error('Lookup requires a numeric instance ID without approval');
  } else if (approval !== plan.approval) throw Error('Review the exact plan before approving a billable creation');
  const env = providerFor(provider).env;
  const token = options.token ?? process.env[env];
  if (!token) throw Error('Set ' + env + ' on the controller');
  const url = instanceId ? plan.url + '/' + instanceId : plan.url;
  const response = await request(url, {
    method: instanceId ? 'GET' : 'POST',
    headers: {Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
    body: instanceId ? undefined : JSON.stringify(plan.body),
    signal: AbortSignal.timeout(30000), redirect: 'error',
  });
  if (!response.ok) throw Error(provider + ' returned HTTP ' + response.status + '. Check the provider console before retrying.');
  const result = await response.json() as {server?: Instance; droplet?: Instance};
  const vm = provider === 'hetzner' ? result.server : result.droplet;
  if (!vm || vm.name !== name || !Number.isSafeInteger(vm.id) || vm.id <= 0 ||
      (instanceId && String(vm.id) !== instanceId)) throw Error('Unexpected VM identity. Inspect the provider console.');
  const host = vm.public_net?.ipv4?.ip ?? vm.networks?.v4?.find(ip => ip.type === 'public')?.ip_address;
  const id = String(vm.id);
  if (!host || !isIPv4(host)) return {instanceId:id, next:'Awaiting public IPv4. Use --lookup ' + id};
  const target: DeploymentTarget = {type:'cloud', provider, host, user:'grph', instanceId:id};
  return {instanceId:id, target, next:'Confirm /var/lib/grph-host-ready and pin the host key from the provider console before deploying.'};
}
