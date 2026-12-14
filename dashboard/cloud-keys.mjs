import { execFileSync } from "node:child_process";

import { existsSync } from "node:fs";
import { join } from "node:path";

const choices = [
  { id: "ed25519", label: "Ed25519", type: "ed25519", wire: ["ssh-ed25519"] },
  {
    id: "mldsa44-ed25519",
    label: "ML-DSA-44 + Ed25519 (post-quantum hybrid)",
    type: "mldsa44-ed25519",
    wire: ["ssh-mldsa44-ed25519@openssh.com", "ssh-mldsa44-ed25519"],
    hybrid: true,
  },
  {
    id: "ecdsa384",
    label: "ECDSA P-384",
    type: "ecdsa",
    bits: "384",
    wire: ["ecdsa-sha2-nistp384"],
  },
  {
    id: "rsa4096",
    label: "RSA 4096",
    type: "rsa",
    bits: "4096",
    wire: ["ssh-rsa"],
  },
];
export function generatedPublicKey(key) {
  const [type, body, extra] = String(key).split(" ");
  return (
    choices.some((c) => c.wire.includes(type)) &&
    !!body &&
    extra === undefined &&
    /^[a-zA-Z0-9+/=]+$/.test(body)
  );
}
export function hybridType(publicKey) {
  const type = publicKey?.split(" ")[0];
  return choices.find((c) => c.hybrid && c.wire.includes(type))
    ? type
    : undefined;
}
export function createSshKeys(runtimeDirectory) {
  // Keep the Foundation client and its key generator on the same OpenSSH release.
  const localTool = (name) => join(runtimeDirectory, "openssh-10.6p2/bin", name);
  const bundled = ["ssh", "ssh-keygen"].every((name) =>
    existsSync(localTool(name)),
  );
  const sshProgram = bundled ? localTool("ssh") : "ssh";
  const keygenProgram = bundled ? localTool("ssh-keygen") : "ssh-keygen";

  function supported(kind) {
    try {
      return execFileSync(sshProgram, ["-Q", kind], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      }).split(/\s+/);
    } catch {
      return [];
    }
  }
  const keys = supported("key");
  const kex = supported("kex");
  const hybridExchange = [
    "mlkem768x25519-sha256",
    "mlkem768nistp256-sha256",
    "sntrup761x25519-sha512",
    "sntrup761x25519-sha512@openssh.com",
  ].filter((k) => kex.includes(k));
  function keyOptions() {
    return choices.map(({ id, label, hybrid, wire }) => ({
      id,
      label,
      hybrid: !!hybrid,
      available:
        wire.some((w) => keys.includes(w)) &&
        (!hybrid || hybridExchange.length > 0),
    }));
  }
  function generation(id = "ed25519") {
    const choice = choices.find((c) => c.id === id);
    if (!choice || !keyOptions().some((c) => c.id === id && c.available))
      throw Error("Choose an SSH key type supported by this controller.");
    return choice;
  }
  function hybridArgs(type, bootstrap = false) {
    if (!type) return [];
    if (!hybridType(type) || !keys.includes(type) || !hybridExchange.length)
      throw Error(
        "The controller needs OpenSSH support for the saved hybrid key and post-quantum key exchange.",
      );
    return [
      "-o",
      "KexAlgorithms=" + hybridExchange.join(","),
      ...(bootstrap
        ? []
        : [
            "-o",
            "PubkeyAcceptedAlgorithms=" + type,
            "-o",
            "PreferredAuthentications=publickey",
          ]),
    ];
  }

  return { sshProgram, keygenProgram, keyOptions, generation, hybridArgs };
}

export const hybridIdentity = Symbol("verified hybrid identity");
