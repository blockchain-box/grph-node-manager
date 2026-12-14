# @grph-net/node-manager

Shared GRPH lifecycle library and JSON CLI for the foundation and independent node operators. Target hosts run signed GRPH operator releases without a GRPH checkout or Go compiler.

## Deploy a node

Install Node.js 22+, Bash, tar, jq, curl and OpenSSL on the host. Service actions use Linux user systemd or macOS launchctl. Use one node per host per network with the release's default ports. Prepare an SSH known-hosts entry and noninteractive SSH authentication before targeting an existing remote machine.

Obtain the release signing **public key** from a trusted source independently of the download server. The signer is authorized to run programs as the target user. Treat the dashboard and CLI like a local administrator shell. Only trusted operators should have access.

```js
import { readFile } from 'node:fs/promises';
import { runNode } from '@grph-net/node-manager';

const node = { name: 'north', network: 'dev', target: { type: 'home' } };
await runNode({
  ...node, action: 'deploy', role: 'rpc', sync: 'block',
  peerTls: { ca: '/srv/grph/ca.pem', cert: '/srv/grph/node.pem', key: '/srv/grph/node.key' },
  manifestUrl: 'https://registry.example/dev/active.json',
  publicKey: await readFile('./foundation-public.pem', 'utf8')
});
await runNode({ ...node, action: 'start' });
console.log((await runNode({ ...node, action: 'status' })).stdout);
```

The CLI accepts the same request on stdin. A successful response contains stdout and stderr. On error the CLI emits an error field and exits nonzero.

```sh
printf '%s\n' '{"action":"status","name":"north","network":"dev"}' | grph-node-manager
```

Use a remote target such as `{type:'cloud', provider:'aws', host:'node.example', user:'operator', instanceId:'i-0123456789abcdef0'}`. Supported providers include AWS, Azure, GCP, DigitalOcean and Hetzner. Supplying an instance ID checks the connected machine's provider metadata before executing the operation. For ordinary SSH use `{type:'ssh', host:'node.example', user:'operator'}`. Target deployment uses an existing host and does not create billable cloud resources.

## Lifecycle

- `deploy` initializes a new home under `~/.grph-nodes/<network>/<name>`. It verifies the Ed25519 envelope, checks the requested network and hashes both downloads before extracting the operator archive. Roles are validator, sentry, rpc and archive. Use block sync for full history. State sync requires two RPC servers and a valid signed trust checkpoint. Actual synchronization begins on start.
- Supply `approveStage: true` only after review when the release policy requires stage approval. Main validators require the absolute `signerSocket` of an operator-owned external consensus signer.
- `identity` returns the public node ID and the local validator's consensus public key. Main validators must obtain the public key from their signer. Registration and sentry approval use the Alchemy Wallet integration separately.
- `start`, `stop`, `restart`, `logs`, `validate` and `status` use the installed release offline. `validate` runs the operator's temporary genesis validation. Check the reported chain, synchronization progress and voting power after startup.
- Stop the node before `backup`. Provide an absolute new `output` path and GPG `recipient` fingerprint on the target.
- For a scheduled `upgrade`, stage the corresponding daemon and release.yml on the target. At the halt, stop the node, back it up and provide the absolute `release` manifest path plus its independently authenticated `releaseSha256`. The native GRPH upgrade command checks the plan and halt height. Start the node after successful installation.

## TLS on independently operated nodes

Install the shared peer CA and a distinct peer certificate and private key on each target before starting. The certificate must allow client and server authentication and include the dialed host or IP in its subject alternative names. Send only absolute paths to files on that host. Supply `peerTls` during deploy or at the first start. The SDK saves these paths for subsequent starts. To rotate files at new paths, pass the updated paths on restart.

The RPC gateway defaults to a loopback listener with a local certificate. To use an existing gateway identity, add `rpcTls: {cert: '/srv/grph/rpc.pem', key: '/srv/grph/rpc.key'}`. This does not change listener exposure.

## Validator registration without a transaction wallet

Use **Enroll → Register a validator** and check the consensus public key against the selected node or external signer. Enter the bond and review it in the owner’s Alchemy Wallet. The owner signs `registerValidator(bytes,uint256)` and the sentry application. The sentry operator approves the application. No wallet credentials are installed on the validator. The node signs consensus messages and uses peer TLS. It does not submit a connection transaction.

For a private tunnel, exchange the public transport keys and Comet node ID through an authenticated channel as below. The legacy SDK call with explicit agent metadata remains available to older integrations. Do not send an empty agent address to request the short form. Omit all metadata fields.

## Home validator behind NAT

Prepare a GRPH transport identity and a peer policy on each target before deployment. Use the matching operator bundle's `bin/grph-p2p keygen identity.json` on each host. Exchange only the printed public keys and set each `peer.yml` file's `allowed_peer` to the other host's public key. Keep each private identity file on its own host.

Add the following option to a validator deploy request. Paths are absolute on the target.

```js
transport: { endpoint: 'home', identity: '/srv/grph/identity.json', policy: '/srv/grph/peer.yml' }
```

Run the validator's `identity` action. Add this option to a sentry deploy request on a separate machine, substituting the returned Comet node ID.

```js
transport: { endpoint: 'sentry', identity: '/srv/grph/identity.json', policy: '/srv/grph/peer.yml', homeNodeId: nodeId },
peerTls: { ca: '/srv/grph/ca.pem', cert: '/srv/grph/sentry.pem', key: '/srv/grph/sentry.key', tunnelTlsName: 'home.example' }
```

Set the sentry's `tunnelTlsName` to a DNS name on the home validator's certificate. Start both services. The private home validator receives connections through the paired sentry. The sentry and ordinary nodes retain the signed bootstrap peers for later starts. Confirm the peer connection and synchronization progress via `status`. UDP connectivity is required on both machines.

## Build and test

Run `npm ci`, `npm test` and `npm pack` from this project. The build uses the reviewed Alchemy browser connector included in this repository. Consumers need only the packed package. Set TEST_ARCHIVE and TEST_GENESIS to matching absolute operator archive and finalized local genesis paths to exercise real block join initialization and public identity extraction in a temporary home.

## Provision a new cloud host

Both applications include the optional `node_modules/.bin/grph-provision` CLI. Existing machines can skip provisioning. Creating a VM incurs ongoing charges. Check your account, region, machine capacity, network rules and current provider pricing before approving.

Prepare a local `vm.json` using an SSH public key ID already registered with the selected provider. Replace the sample values with your region and size and pin a reviewed Node 24 release using the corresponding [official signed checksums](https://nodejs.org/dist/) for the Linux x64 or arm64 tar.xz.

```json
{
  "provider": "hetzner",
  "name": "grph-east",
  "region": "fsn1",
  "size": "cx33",
  "sshKeyId": 12345,
  "nodeVersion": "24.16.0",
  "nodeSha256": "REPLACE_WITH_64_LOWERCASE_HEX_DIGITS"
}
```

[Hetzner](https://docs.hetzner.cloud/reference/cloud) uses `HCLOUD_TOKEN`. For [DigitalOcean](https://docs.digitalocean.com/reference/api/digitalocean/), select `digitalocean`, an x64 size and region such as `s-4vcpu-8gb` and `fra1`, and use `DIGITALOCEAN_TOKEN`. Keep the token in the controller environment.

```sh
node_modules/.bin/grph-provision < vm.json
node_modules/.bin/grph-provision --approve REVIEWED_PLAN_HASH < vm.json
node_modules/.bin/grph-provision --lookup INSTANCE_ID < vm.json
```

Preview runs offline. Each approved invocation requests one new VM. After a timeout check your provider console before retrying. Lookup reads the VM by ID and returns a cloud target once it has public IPv4. For SDK use import `provision` from `@grph-net/node-manager/provision` and pass the same object and optional `{ approval }` or `{ instanceId }`.

The Ubuntu 24.04 bootstrap installs prerequisites and gives the unprivileged `grph` user access via the image's initial root authorized keys. Review account-wide default keys and restrict inbound SSH at the provider. Before deploying, use the trusted provider console to confirm `/var/lib/grph-host-ready` exists and read `/etc/ssh/ssh_host_ed25519_key.pub`. Pin its verified key in your controller's `~/.ssh/known_hosts` under the returned IP. Pass the returned `target` to `runNode` or enter its fields in the dashboard. Manage firewalls and backups through the provider. See permanent cleanup below for dedicated VM removal.

## Shared consoles

The Foundation browser components, routes, session client and types live under `@grph-net/node-manager/ui/foundation/*`. The two frontends compile TSX and CSS using their own React, React Router, TanStack Query and Lucide installations. Both serve the original console logo at `/graphene-logo.png`. CLI users can omit the UI peers.

The dashboard modules under `@grph-net/node-manager/dashboard/*` own profile lifecycle, vault, cloud, logs, recovery, resource readings, service controls and API dispatch. Each server authenticates requests and checks their origin before dispatch. Deployment supplies network creation and website publishing. Participant supplies signed joins and validator access policy. Both supply their own storage paths and keystore integration.

## Release on GitHub

Both applications can install a versioned GitHub release asset directly. The archive contains the compiled CLI, wallet connector, dashboard modules, UI and guides. The GitHub source archive alone lacks the compiled files.

1. Update the version in the manifest and lockfile, then run `npm ci`, `npm test` and `node scripts/distribute.mjs --archive`. This last step installs a local candidate for testing in the two sibling checkouts.
2. Run the consumer checks below. Review the package contents and confirm public distribution is approved. Commit the source and tag that commit with the package version, for example `v1.1.0`.
3. Push the commit and tag. Run the Node manager CI workflow manually on the tag with the release option enabled. It tests Node 22 and 24, checks the tag against the manifest and publishes the Node 24 archive. For a manually reviewed local archive, use `gh release create v1.1.0 ./grph-net-node-manager-1.1.0.tgz --verify-tag --generate-notes` instead.
4. Keep the reviewed archive in the manager directory. For a CI build, download the release asset there first. Run `node scripts/distribute.mjs --github`. It verifies the asset, updates both manifests and lockfiles, and removes the temporary package from the kit list and vendor directories. Run `npm ci` in each project and repeat the consumer checks. Commit the dependency updates with each consumer.
5. Keep published assets immutable. Ship fixes with a new version. To roll back, restore the previous matching consumer code, manifest and lockfile.

## Alternative npm registry release

Use one reviewed archive for both apps. The separate signed network release registry distributes node software and does not host this npm dependency.

1. Choose a new version in the manager manifest and lockfile. Run `npm ci`, `npm test` and `node scripts/distribute.mjs --archive` from the manager checkout. The last command builds and installs the candidate in both sibling checkouts for testing before publication.
2. Run `npm run build` and `npm run test:dashboard` in grph-deployment. Run `npm run typecheck:ui`, `npm test` and `npm run package:operator-kit` in graphene-node. Review the archive contents, including the bundled Alchemy connector and server helpers. Keep credentials and release signing keys outside the archive.
3. For public operator kits, verify publishing rights to the npm organization `@grph-net` and approval to distribute the contents publicly. From an authorized account, publish the reviewed bytes with [npm publish](https://docs.npmjs.com/cli/v11/commands/npm-publish/). For version 1.1.0 the command is `npm publish ./grph-net-node-manager-1.1.0.tgz --access public`. A private registry requires read access for every installer, including kit recipients.
4. Run `node scripts/distribute.mjs` with that same archive present. It checks the registry SHA-512 integrity before installing the exact version, refreshes both lockfiles and removes the old manager archive from both vendor directories and the kit list. The sibling paths are only used by this maintainer command. Each consumer then builds independently with `npm ci`.
5. Repeat the checks in step 2 and commit each consumer manifest, lockfile and archive removal together with the code that uses the new version. Include the updated kit list in graphene-node. For a rollback restore the matching consumer code and lockfiles from the preceding release.

### Reset network on this computer

Select **GRPH nodes → Reset network** in each console. [View the reset screen](guide/reset.png). Select Local, Dev, Test (Staging) or Main (Production). No node or cloud selection is needed. Stop Compose workloads, confirm validator exits and retire remote infrastructure first. The reset never connects to a cloud provider. Removing SSH keys, access profiles and infrastructure records can make remote systems unreachable while billing continues.

The preview covers managed GRPH installations and dashboard files for the selected network only. Shared credentials stay in place. The foundation includes stage settings, generated identities, genesis drafts and bundles, local validator data, old reset archives and generated controller key pairs. New founder homes and outputs created by the foundation genesis command are tracked by directory identity. Earlier custom exports and pre-existing founder folders are outside automatic reset. The operator console includes imported workspaces, keys and node data. Deleting a listed Alchemy recovery file requires separate approval. This does not revoke a wallet or erase external backups.

Check every path, type the matching phrase such as `RESET DEV PERMANENTLY` and confirm. Reload the page. If the inventory changed, preview again.

### Permanent cleanup

In either dashboard, open **GRPH nodes → Danger zone** or the [illustrated cleanup guide](guide/cleanup.png). Select a location and preview changes. The controller issues one single-use review lasting ten minutes and checks the inventory again on confirmation. Verify validator exit on-chain before destroying keys. No transaction is submitted by cleanup.

- **Reset node** stops the service, preserves node keys and validator signing state, removes chain databases and snapshots, and selects block replay. Start it again in Manage. Upgraded homes require manual review.
- **Delete node** removes the entire selected installation. **Delete network** and **Factory reset** cover one or all networks in the selected accounts’ default `~/.grph-nodes` directories. Recent browser profiles are optional host suggestions. Include missing hosts separately. Bulk deletion retains VMs.
- **Delete node and infrastructure** destroys one dedicated, tagged VM including its local disk. Use its public IPv4 address, SSH user `grph`, numeric instance ID and the controller environment variable `HCLOUD_TOKEN` or `DIGITALOCEAN_TOKEN`. Other providers require separate VM removal.
- Factory reset can also remove the current console’s listed history and saved credential files. First remove older Compose deployments through their own controls. External backups, signers, DNS, custom roots, published releases, snapshots, other operators and on-chain data are outside this cleanup. File deletion cannot guarantee physical erasure.

If a host becomes unavailable, some actions may have completed. Check the provider and preview remaining resources again. Never restart a second copy of an active validator.

## Package checks

CI builds from this repository alone. The generated `scripts/connector.js` contains only the browser exports used by the wallet integration and their dependencies. To update it, build the approved Alchemy SDK separately and run `node scripts/refresh-connector.mjs /path/to/connect/dist/index.js`. Review the generated connector and rerun the tests before including it in a public release.
