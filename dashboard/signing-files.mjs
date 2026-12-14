// Shared by the controller and the SSH worker. Only fixed, owned files in
// the stopped node home are eligible. Never follow a path supplied in TOML.
import { join } from "node:path";
import { readFileSync, lstatSync, realpathSync, existsSync } from "node:fs";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  verify,
} from "node:crypto";

export const sha = (data) => createHash("sha256").update(data).digest("hex");
export const signingPaths = [
  "config/priv_validator_key.json",
  "data/priv_validator_state.json",
  "config/node_key.json",
];
export function ownedFile(root, name, max = 131072) {
  const path = join(root, name);
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.uid !== process.getuid() ||
    stat.nlink !== 1 ||
    stat.size > max ||
    realpathSync(path) !== join(realpathSync(root), name)
  )
    throw Error("Unsafe validator recovery file.");
  return readFileSync(path, "utf8");
}

export function snapshot(home, digest, external = false) {
  if (!lstatSync(home).isDirectory()) throw Error("Invalid validator home.");
  const config = ownedFile(home, "config/config.toml");
  if (sha(ownedFile(home, "config/genesis.json", 128 * 1024 * 1024)) !== digest)
    throw Error("Genesis mismatch during backup.");
  if (
    external ||
    config.includes(
      'priv_validator_key_file = "config/sentry-placeholder-key.json"',
    )
  ) {
    if (
      existsSync(join(home, signingPaths[0])) ||
      !(external
        ? /^priv_validator_laddr = "unix:\/\/[^"]+"$/m.test(config)
        : true)
    )
      throw Error("Check external signer configuration.");
    return null;
  }
  if (
    !/^priv_validator_key_file = "config\/priv_validator_key\.json"$/m.test(
      config,
    ) ||
    !/^priv_validator_state_file = "data\/priv_validator_state\.json"$/m.test(
      config,
    ) ||
    !/^priv_validator_laddr = ""$/m.test(config)
  )
    throw Error("Unsupported signing file configuration. Removal cancelled.");
  return signingPaths.map((file) => ownedFile(home, file));
}

// The current release uses expanded ML-DSA-65 private keys and Ed25519 peers.
// Decode as PKCS#8 to derive and check each public key without signing anything.
function derive(bytes, ml) {
  const header = ml
    ? "30820fd8020100300b060960864801650304031204820fc404820fc0"
    : "302e020100300506032b657004220420";
  if (bytes.length !== (ml ? 4032 : 64)) throw Error();
  const key = createPrivateKey({
    type: "pkcs8",
    format: "der",
    key: Buffer.concat([
      Buffer.from(header, "hex"),
      ml ? bytes : bytes.subarray(0, 32),
    ]),
  });
  const pub = createPublicKey(key);
  const raw = pub
    .export({ type: "spki", format: "der" })
    .subarray(ml ? -1952 : -32);
  if (
    ml &&
    !createHash("shake256", { outputLength: 64 })
      .update(raw)
      .digest()
      .equals(bytes.subarray(64, 128))
  )
    throw Error();
  if (!ml && !raw.equals(bytes.subarray(32))) throw Error();
  return { pub, raw, id: sha(raw).slice(0, 40) };
}
// CometBFT signs a length-prefixed canonical proposal or vote. Its first
// three fields bind the type, sfixed64 height and optional sfixed64 round.
// The final field binds the exact chain ID (field 7 for proposals, 6 for votes).
function matchesState(msg, chain, height, round, step) {
  let offset = 0,
    size = 0;
  for (let shift = 0; shift <= 21; shift += 7) {
    const b = msg[offset++];
    size |= (b & 127) << shift;
    if (!(b & 128)) break;
  }
  if (
    size !== msg.length - offset ||
    msg[offset++] !== 8 ||
    msg[offset++] !== [0, 32, 1, 2][step] ||
    msg[offset++] !== 17 ||
    msg.readBigInt64LE(offset) !== BigInt(height)
  )
    return false;
  offset += 8;
  const signedRound = msg[offset] === 25 ? msg.readBigInt64LE(offset + 1) : 0n;
  const id = Buffer.from(chain);
  const suffix = Buffer.concat([
    Buffer.from([step === 1 ? 58 : 50, id.length]),
    id,
  ]);
  return (
    signedRound === BigInt(round) &&
    id.length > 0 &&
    id.length < 128 &&
    msg.subarray(-suffix.length).equals(suffix)
  );
}
export function validateSigning(files, expected, chain) {
  try {
    if (
      !Array.isArray(files) ||
      files.length !== 3 ||
      files.some((s) => typeof s !== "string" || s.length > 131072)
    )
      throw Error();
    const [key, state, node] = files.map((s) => JSON.parse(s));
    if (node.priv_key.type !== "tendermint/PrivKeyEd25519") throw Error();
    const peer = derive(Buffer.from(node.priv_key.value, "base64"), false);
    const { pub, raw, id } = derive(
      Buffer.from(key.priv_key.value, "base64"),
      true,
    );
    if (
      (expected && peer.id !== expected) ||
      key.address !== id.toUpperCase() ||
      key.pub_key.value !== raw.toString("base64") ||
      key.priv_key.type !== "cometbft/PrivKeyMlDsa65" ||
      key.pub_key.type !== "cometbft/PubKeyMlDsa65"
    )
      throw Error();
    const { height, round, step } = state;
    if (
      typeof height !== "string" ||
      !/^(0|[1-9][0-9]{0,18})$/.test(height) ||
      !Number.isSafeInteger(round) ||
      round < 0 ||
      ![0, 1, 2, 3].includes(step)
    )
      throw Error();
    if (height === "0") {
      if (round || step || state.signature || state.signbytes) throw Error();
    } else {
      const msg = Buffer.from(state.signbytes, "hex");
      if (
        !step ||
        !msg.length ||
        msg.toString("hex") !== state.signbytes.toLowerCase() ||
        !matchesState(msg, chain, height, round, step) ||
        Buffer.from(state.signature, "base64").toString("base64") !==
          state.signature ||
        !verify(null, msg, pub, Buffer.from(state.signature, "base64"))
      )
        throw Error();
    }
    return { height, round, step, address: key.address, peer: peer.id };
  } catch {
    throw Error(
      "Cannot verify the consensus key, peer identity or last signing state. Removal cancelled. Check the original files and Node.js ML-DSA support.",
    );
  }
}
