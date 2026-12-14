import { createHash } from "node:crypto";

// Only metadata is returned by list. Resolve an individual item again from
// the authenticated vault on every reveal, never from a browser-supplied path.
export function vaultInventory(data, profiles, requested, participantJoins) {
  const targets = new Map();
  const cloudTargets = new Map();
  // Only attach a removal to the metadata for records we can safely detach.
  // Never deserialize a property name or path from the browser.
  function allow(start, remove) {
    const rows = items.slice(start);
    if (!rows.length) return;
    const target = rows[0].id;
    if (targets.has(target))
      throw Error(
        "Duplicate inventory identity. Check the vault before removing credentials.",
      );
    targets.set(target, remove);
    for (const row of rows) row.target = target;
    return target;
  }
  const items = [];
  let selected;
  function add(group, label, usage, value, scope = group) {
    if (!value) return;
    const id = createHash("sha256")
      .update(JSON.stringify([scope, label]))
      .digest("hex");
    items.push({ id, group, label, usage });
    if (requested === id)
      selected =
        typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }
  function pair(group, label, usage, p, remove) {
    const start = items.length;
    add(group, label + " · private key", usage, p?.key);
    add(group, label + " · certificate", usage, p?.cert);
    if (remove) allow(start, remove);
  }
  const uses = new Map();
  function usage(id, label) {
    if (!id) return;
    if (!uses.has(id)) uses.set(id, new Set());
    uses.get(id).add(label);
  }
  function network(group, entry, names = {}, detached = false) {
    if (!entry) return;
    pair(
      group,
      "Peer authority",
      "Signs node identities for this network.",
      entry.ca,
      detached && (() => delete entry.ca),
    );
    for (const owner of entry.owners ?? []) {
      const start = items.length;
      add(
        group,
        owner.name + " · recovery phrase",
        "Recovers the founder’s owner account.",
        owner.mnemonic,
      );
      add(
        group,
        owner.name + " · owner keyring",
        "Owner account recovery files encoded in base64.",
        owner.keyring,
      );
      if (detached)
        allow(start, () => {
          entry.owners = entry.owners.filter((o) => o !== owner);
        });
    }
    for (const p of entry.peers ?? [])
      pair(
        group,
        p.name,
        "Authenticates the node to network peers.",
        p,
        detached &&
          (() => {
            entry.peers = entry.peers.filter((x) => x !== p);
          }),
      );
    for (const [id, p] of Object.entries(entry.followers ?? {}))
      pair(
        group,
        (names[id] ?? "Peer") + " · " + id,
        "Authenticates the joined node to network peers.",
        p,
        detached && (() => delete entry.followers[id]),
      );
  }
  let uncertain =
    !!data.pendingRemoval?.length ||
    !!Object.keys(data.pendingNetworks ?? {}).length;
  for (const [stage, profile] of Object.entries(profiles)) {
    let refs;
    try {
      refs = profile.references();
    } catch {
      uncertain = true;
    }

    if (data[stage] && !refs) uncertain = true;
    usage(refs?.remote?.connection, stage + " founders");
    for (const n of refs?.nodes ?? [])
      usage(n.remote?.connection, stage + " / " + n.name);
    if (!data[stage]) continue;
    const group = stage + " · " + data[stage].digest.slice(0, 12);
    const start = items.length;
    network(
      group,
      data[stage],
      Object.fromEntries((refs?.nodes ?? []).map((n) => [n.id, n.name])),
    );
    for (const row of items.slice(start)) {
      row.inUse = !!refs;
      row.reason = refs
        ? "Used by the " +
          stage +
          " network profile. " +
          (participantJoins
            ? "These credentials are required by the active profile."
            : "Manage its credentials in Network setup.")
        : "The " + stage + " profile could not be verified.";
    }
  }
  const active = new Set(uses.keys());
  for (const a of data.archives ?? []) {
    const group =
      "Archived · " +
      a.network +
      " / " +
      (a.name ?? "whole network") +
      " · " +
      a.removed;
    const start = items.length;
    const related = [
      ...(a.full ? ["network copy " + a.full.id?.slice(0, 8)] : []),
      ...(data.recoveries ?? [])
        .filter((r) => r.network === a.network && r.digest === a.digest)
        .map((r) => r.name + " (" + r.id.slice(0, 8) + ")"),
      ...(data.snapshots ?? [])
        .filter((c) => c.network === a.network && c.full.digest === a.digest)
        .map((c) => (c.node || "network") + " (" + c.full.id.slice(0, 8) + ")"),
    ];
    const reason = !a.digest
      ? "The archived genesis is unknown."
      : related.length
        ? "Vault protects archives with this genesis while these backups exist — " +
          related.join(", ") +
          ". Review them in Backups & recovery."
        : uncertain
          ? "Profile usage could not be verified."
          : undefined;
    network(group, a.credentials, a.names, !reason);
    if (reason) for (const row of items.slice(start)) row.reason = reason;
    for (const ref of a.connections ?? [])
      usage(ref.id, "Previously " + ref.label);
  }
  const registryStart = items.length;
  pair(
    "Registry installations",
    "Local authority",
    "Signs peer certificates for separately installed Local nodes.",
    data.ca,
  );
  for (const peer of data.peers ?? [])
    pair(
      "Registry installations",
      peer.name,
      "Peer authentication for the Local registry installation.",
      peer,
    );
  for (const row of items.slice(registryStart))
    row.reason = row.label.startsWith("Local authority ·")
      ? "Shared registry trust authority. Vault keeps the signing key and certificate even when there are no installed nodes."
      : "Issued registry identity. Manage it with the associated Local installation.";
  for (const c of data.cloud ?? []) {
    const start = items.length;
    const group = c.provider + " · " + c.name;
    const used =
      [...(uses.get(c.id) ?? [])].join(", ") || "No profile reference found";
    const purpose = "Lists existing cloud servers. " + used;
    add(group, "API token", purpose, c.token, c.id);
    add(group, "Access key ID", purpose, c.access, c.id);
    add(group, "Secret access key", purpose, c.secret, c.id);
    add(group, "Session token", purpose, c.session, c.id);
    add(group, "Service account JSON", purpose, c.service, c.id);
    add(
      group,
      "SSH private key",
      "Connects to selected servers. " + used,
      c.key,
      c.id,
    );
    add(
      group,
      "SSH public key",
      "Authorizes the matching private key on servers. " + used,
      c.publicKey,
      c.id,
    );
    for (const route of c.routes ?? [])
      add(
        group,
        "Private SSH host pin · " + route.server,
        "Verifies the private SSH listener on " + route.host,
        route.pin,
        c.id + route.id,
      );
    add(
      group,
      "SSH host keys",
      "Verifies server identity. " + used,
      c.pins,
      c.id,
    );
    const reason = uncertain
      ? "Profile usage could not be verified."
      : active.has(c.id)
        ? "A network or node uses this connection."
        : undefined;
    if (reason)
      for (const row of items.slice(start)) {
        row.reason = reason;
        row.inUse = active.has(c.id);
      }
    else {
      const target = allow(start, () => {
        data.cloud = data.cloud.filter((x) => x !== c);
      });
      if (target) cloudTargets.set(c.id, target);
    }
  }
  if (requested !== undefined) {
    if (!selected)
      throw Error("Entry unavailable. Refresh the vault inventory.");
    return { value: selected };
  }
  for (const s of data.secrets) {
    targets.set("service:" + s.name, () => {
      data.secrets = data.secrets.filter((x) => x !== s);
    });
  }
  return { entries: items, targets, cloudTargets };
}
