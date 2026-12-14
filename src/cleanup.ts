import { randomUUID } from "node:crypto";
import { inspectLocal, removeLocal } from "./local-reset.js";
import { setTimeout as delay } from "node:timers/promises";
import { inspectOrRemove, type DeploymentTarget } from "./targets.js";
import type { Selection } from "./cleanup-host.js";
import { runNode, type NodeRequest } from "./manager.js";

type Review = Selection & {
  action: "cleanup-preview";
  targets: DeploymentTarget[];
  clearSettings?: boolean;
};
type LocalNetworkReset = { action: "cleanup-preview"; scope: "local-network";network:string };
type Approval = {
  confirmLocalLoss?: boolean;
  confirmRecovery?: boolean;
  action: "cleanup-apply";
  ticket: string;
  confirmation: string;
  validatorExit?: boolean;
  dedicated?: boolean;
};
export type CleanupRequest = Review | Approval | LocalNetworkReset;
type Options = {
  lockLocalReset?: (stage:string) => Promise<() => void>;
  dashboardFiles?: (stage?:string) => Promise<string[]>;
  afterClear?: (stage?:string) => void;
  request?: typeof fetch;
};
const result = (value: unknown) => ({
  stdout: JSON.stringify(value),
  stderr: "",
});

async function dedicatedVM(target: DeploymentTarget, request: typeof fetch) {
  if (
    target.type !== "cloud" ||
    !["hetzner", "digitalocean"].includes(target.provider) ||
    !target.instanceId ||
    !/^[1-9]\d*$/.test(target.instanceId) ||
    target.user !== "grph"
  )
    throw Error(
      "Use a dedicated SDK-provisioned Hetzner or DigitalOcean VM, user grph and its numeric instance ID.",
    );
  const hetzner = target.provider === "hetzner";
  const env = hetzner ? "HCLOUD_TOKEN" : "DIGITALOCEAN_TOKEN";
  if (!process.env[env])
    throw Error(
      "Set " + env + " on the controller. No credentials are sent over SSH.",
    );
  const url =
    (hetzner
      ? "https://api.hetzner.cloud/v1/servers/"
      : "https://api.digitalocean.com/v2/droplets/") + target.instanceId;
  const call = (method: string) =>
    request(url, {
      method,
      headers: { Authorization: "Bearer " + process.env[env] },
      signal: AbortSignal.timeout(20000),
      redirect: "error",
    });
  const response = await call("GET");
  if (!response.ok)
    throw Error(
      "Unable to verify the dedicated VM. Check the provider account.",
    );
  const data = await response.json();
  const vm = hetzner ? data.server : data.droplet;
  const ip = hetzner
    ? vm?.public_net?.ipv4?.ip
    : vm?.networks?.v4?.find((row: { type: string }) => row.type === "public")
        ?.ip_address;
  const managed = hetzner
    ? vm?.labels?.["grph-managed"] === "true"
    : vm?.tags?.includes("grph-managed");
  if (
    !managed ||
    String(vm.id) !== target.instanceId ||
    !ip ||
    target.host !== ip
  )
    throw Error(
      "VM ID, public IP or GRPH ownership tag does not match. Refusing infrastructure deletion.",
    );
  const volumes = hetzner ? vm.volumes : vm.volume_ids;
  if (!Array.isArray(volumes) || volumes.length)
    throw Error(
      "Inspect attached volumes in the provider console before deleting this VM.",
    );
  return {
    detail: {
      provider: target.provider,
      id: target.instanceId,
      name: vm.name,
      ip,
      created: vm.created ?? vm.created_at,
    },
    async destroy() {
      const deletion = await call("DELETE");
      if (!deletion.ok)
        throw Error(
          "VM deletion was not confirmed. Inspect the provider console.",
        );
      for (let i = 0; i < 30; i++) {
        const check = await call("GET");
        if (check.status === 404) return;
        if (!check.ok) break;
        await delay(2000);
      }
      throw Error(
        "VM removal is unconfirmed. Verify the instance in the provider console before retrying.",
      );
    },
  };
}

async function inventory(
  review: Review,
  options: Options,
  localNetwork: boolean,
) {
  const { scope, network, name, targets, clearSettings } = review;
  const bulk = scope === "network" || scope === "factory";
  if (
    !Array.isArray(targets) ||
    !targets.length ||
    targets.length > 64 ||
    (!bulk && targets.length !== 1)
  )
    throw Error("Select the hosts to inspect.");
  if (clearSettings !== undefined && typeof clearSettings !== "boolean")
    throw Error("Invalid settings selection.");
  if (clearSettings && ((!localNetwork && scope !== "factory") || !options.dashboardFiles))
    throw Error("Dashboard cleanup is only available during a factory reset.");
  const selection = { scope, network, name };
  const hosts: (Awaited<ReturnType<typeof inspectOrRemove>> & {
    target: DeploymentTarget;
  })[] = [];
  for (const target of targets) {
    const plan = await inspectOrRemove(target, selection);
    if (!/^[a-f0-9]{64}$/.test(plan.fingerprint))
      throw Error("Invalid inventory fingerprint.");
    if (hosts.some((h) => h.fingerprint === plan.fingerprint && h.nodes.length))
      throw Error("Duplicate node inventory. Review one host at a time.");
    hosts.push({ ...plan, target });
  }
  const vm =
    scope === "infrastructure"
      ? await dedicatedVM(targets[0], options.request ?? fetch)
      : undefined;
  const stage = localNetwork ? (network==="main"?"production":network==="test"?"staging":network) : undefined;
  const files = [];
  if (clearSettings) {
    for (const path of new Set(await options.dashboardFiles!(stage)))
      files.push(await inspectLocal(path, localNetwork));
  }
  if (localNetwork) {
    for (const file of files) {
      if (files.some(other=>file.path.startsWith(other.path+"/")) ||
          hosts.some(host=>file.path===host.root || file.path.startsWith(host.root+"/") || host.root.startsWith(file.path+"/")))
        throw Error("Overlapping reset directories. Check "+file.path);
    }
  }
  const recovery = files.some((f) =>
    f.path.endsWith("/alchemy-recovery-phrase.txt"),
  );
  const validators = hosts.some((h) =>
    h.nodes.some((n) => n.role === "validator"),
  );
  const phrase = localNetwork
    ? "RESET "+network.toUpperCase()+" PERMANENTLY"
    : scope === "factory"
      ? "FACTORY RESET PERMANENTLY"
      : scope === "network"
        ? "DELETE " + network.toUpperCase() + " PERMANENTLY"
        : scope === "infrastructure"
          ? "DESTROY VM " + vm!.detail.id + " AND " + name
          : (scope === "reset" ? "RESET " : "DELETE ") + network + "/" + name;
  return {
    plan: {
      localNetwork,stage,
      recovery,
      selection,
      hosts,
      files,
      validators,
      vm: vm?.detail,
      phrase,
    },
    vm,
  };
}

// One short-lived, single-use review per dashboard session. Never accept deletion paths from the client.
export function createNodeManager(options: Options = {}) {
  type Inventory = Awaited<ReturnType<typeof inventory>>;
  let pending:
    | {
        ticket: string;
        expires: number;
        review: Review;
        plan: Inventory["plan"];
      }
    | undefined;
  return async (input: NodeRequest | CleanupRequest) => {
    if (input.action === "cleanup-preview") {
      pending = undefined;
      const localNetwork = input.scope === "local-network";
      if(input.scope==="local-network" && !["local","dev","test","main"].includes(input.network))
        throw Error("Choose a network to reset.");
      const review: Review =
        input.scope === "local-network"
          ? {
              action: "cleanup-preview",
              scope: "network",
              targets: [{ type: "home" }],
              network: input.network,
              name: "",
              clearSettings: true,
            }
          : structuredClone(input);
      const { plan } = await inventory(review, options, localNetwork);
      pending = {
        review,
        plan,
        ticket: randomUUID(),
        expires: Date.now() + 600000,
      };
      return result({ ...plan, ticket: pending.ticket });
    }
    if (input.action !== "cleanup-apply") return runNode(input);
    const saved = pending;
    if (!saved || saved.ticket !== input.ticket || saved.expires < Date.now())
      throw Error("Review has expired or was replaced. Preview cleanup again.");
    const { plan, review } = saved;
    if (
      input.confirmation !== plan.phrase ||
      (plan.localNetwork && input.confirmLocalLoss !== true) ||
      (plan.recovery && input.confirmRecovery !== true) ||
      (plan.validators &&
        review.scope !== "reset" &&
        input.validatorExit !== true) ||
      (plan.vm && input.dedicated !== true)
    )
      throw Error("Complete the exact confirmation and acknowledgements.");
    pending = undefined;
    const release = plan.localNetwork
      ? await options.lockLocalReset?.(plan.stage!)
      : undefined;
    try {
      const fresh = await inventory(review, options, plan.localNetwork);
      if (JSON.stringify(fresh.plan) !== JSON.stringify(plan))
        throw Error("Inventory changed. Preview cleanup again.");
      if (fresh.vm) await fresh.vm.destroy();
      else {
        for (const host of plan.hosts) {
          if (host.nodes.length)
            await inspectOrRemove(host.target, {
              ...plan.selection,
              fingerprint: host.fingerprint,
            });
        }
      }
      if (review.clearSettings) {
        for (const file of plan.files) await removeLocal(file);
        options.afterClear?.(plan.stage);
      }
      return result({
        completed: true,
        scope: plan.localNetwork ? "local-network" : review.scope,
        count: plan.hosts.reduce((sum, h) => sum + h.nodes.length, 0),
      });
    } finally {
      release?.();
    }
  };
}
