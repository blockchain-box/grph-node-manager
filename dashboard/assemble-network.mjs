import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

export async function assembleNetwork(
  {
    main,
    local,
    network,
    chain,
    folder,
    dir,
    bundle,
    genesis,
    home,
    env,
    founders,
    command,
    environment,
    releaseFiles,
    installBundle,
    unlock,
    save,
    cloud,
    read,
    write,
    hash,
    persist,
  },
  { names, password, operators, confirmation, target },
) {
  if (main && confirmation !== "REHEARSE MAIN")
    throw Error("Type REHEARSE MAIN to approve this isolated rehearsal.");

  const validators = founders(names, network);
  if (main) {
    if (!Array.isArray(operators) || operators.length !== names.length)
      throw Error("Supply one signed genesis transaction per founder.");
    for (const [i, v] of validators.entries()) {
      const { socket, tx } = operators[i] ?? {};
      if (
        typeof socket !== "string" ||
        !/^\/[a-zA-Z0-9._/-]+\.sock$/.test(socket) ||
        socket.length > 95 ||
        socket.includes("..") ||
        (!target &&
          (existsSync(socket) ||
            !lstatSync(join(socket, "..")).isDirectory() ||
            lstatSync(join(socket, "..")).mode & 0o077))
      )
        throw Error(
          "Use an unused .sock path in a private directory for each signer (maximum 95 characters).",
        );
      if (
        !tx?.body?.messages?.[0]?.validator_address ||
        !tx.signatures?.length
      )
        throw Error(
          "Choose a public, signed genesis transaction for each operator.",
        );
      v.socket = socket;
      v.address = tx.body.messages[0].validator_address;
      v.signerHash = createHash("sha256")
        .update(String(tx.body.messages[0].pubkey?.key))
        .digest("hex");
    }
    if (new Set(validators.map((v) => v.socket)).size !== validators.length)
      throw Error("Use separate signer sockets.");
  }
  const vault = unlock(password);
  if (vault[network] || existsSync(dir))
    throw Error(
      "This network workspace already exists. Reopen the wizard to resume it.",
    );
  const { m, artifact, archive, envelope } = releaseFiles();
  if (network !== "dev")
    mkdirSync(join(folder, "profiles"), { recursive: true, mode: 0o700 });
  mkdirSync(dir, { mode: 0o700 });
  let committed = false;
  try {
    const { balance, bond } = await installBundle(
      validators,
      artifact,
      archive,
    );
    if (target) {
      const result = await cloud.install(target, vault, {
        action: "assemble",
        names,
        ...(main
          ? {
              operators: operators.map(({ socket, tx }) => ({ socket, tx })),
              confirmation,
            }
          : {}),
      });
      if (
        JSON.parse(result.genesis).chain_id !== chain ||
        result.validators.length !== validators.length
      )
        throw Error("Unexpected cloud genesis.");
      for (const [i, v] of validators.entries()) {
        const remote = result.validators[i];
        if (
          v.name !== remote.name ||
          !/^[a-f0-9]{40}$/i.test(remote.id) ||
          JSON.stringify(remote.ports) !== JSON.stringify(v.ports)
        )
          throw Error("Unexpected cloud validator identity.");
        v.id = remote.id;
        v.address = remote.address;
      }
      mkdirSync(join(dir, "export"));
      write(genesis, result.genesis);
      const digest = hash(genesis);
      persist({
        network,
        validators,
        digest,
        version: m.version,
        remote: result.remote,
      });
      vault[network] = { owners: result.owners, digest, envelope };
      save(vault, password);
      committed = true;
      return;
    }
    const txs = join(dir, "gentxs");
    mkdirSync(txs);
    const owners = [];
    if (local) {
      const v = validators[0],
        h = home(v);
      await command(
        "Local genesis",
        join(bundle, "scripts/operate.sh"),
        ["genesis"],
        {
          GRPH_NODE_HOME: h,
          GRPH_NODE_PORTS: JSON.stringify(v.ports),
          OUTPUT: join(dir, "export"),
        },
      );
      const ring = join(h, "keyring-test");
      v.address = await command("Local founder address", env.GRPHD, [
        "keys",
        "show",
        "validator",
        "-a",
        "--keyring-backend",
        "test",
        "--home",
        h,
      ]);
      owners.push({
        name: v.name,
        keyring: readdirSync(ring).map((file) => ({
          file,
          content: readFileSync(join(ring, file)).toString("base64"),
        })),
      });
      rmSync(ring, { recursive: true });
      v.id = await command("Local peer identity", env.GRPHD, [
        "comet",
        "show-node-id",
        "--home",
        h,
      ]);
    } else {
      if (main)
        operators.forEach(({ tx }, i) =>
          write(join(txs, validators[i].name + ".json"), JSON.stringify(tx)),
        );
      else
        for (const v of validators) {
          const h = home(v);
          const daemon = (label, ...args) =>
            command(label, env.GRPHD, [...args, "--home", h]);
          await daemon(
            "validator initialization",
            "init",
            v.name,
            "--consensus-key-algo",
            "ml_dsa_65",
            "--chain-id",
            chain,
          );
          for (const [key, value] of [
            ["allow_duplicate_ip", "true"],
            ["addr_book_strict", "false"],
          ])
            await daemon(
              "peer settings",
              "config",
              "set",
              "config",
              "p2p." + key,
              value,
              "--skip-validate",
            );
          v.id = await daemon("peer identity", "comet", "show-node-id");
          const temp = mkdtempSync(join(dir, ".owner-"));
          const flags = ["--keyring-backend", "test", "--keyring-dir", temp];
          try {
            const owner = JSON.parse(
              await daemon(
                "owner",
                "keys",
                "add",
                "validator",
                "--algo",
                "eth_secp256k1",
                ...flags,
                "--output",
                "json",
              ),
            );
            if (!owner.mnemonic || !owner.address)
              throw Error("Missing founder recovery information.");
            owners.push({ name: v.name, mnemonic: owner.mnemonic });
            v.address = owner.address;
            await daemon(
              "founder allocation",
              "genesis",
              "add-genesis-account",
              v.address,
              balance,
            );
            await daemon(
              "offline validator signature",
              "genesis",
              "gentx",
              "validator",
              bond,
              "--chain-id",
              chain,
              ...flags,
              "--gas-prices",
              "1000000000agrph",
              "--ip",
              "127.0.0.1",
              "--p2p-port",
              String(v.ports.p2p),
              "--output-document",
              join(txs, v.name + ".json"),
            );
          } finally {
            rmSync(temp, { recursive: true, force: true });
          }
        }
      await command(
        "genesis assembly",
        join(bundle, "scripts/operate.sh"),
        ["genesis"],
        {
          GRPH_NODE_HOME: join(dir, "coordinator"),
          ...(main ? { GRPH_SIGNER_SOCKET: validators[0].socket } : {}),
          GRPH_OPERATOR_GENTXS: txs,
          OUTPUT: join(dir, "export"),
        },
      );
    }
    if (JSON.parse(read(genesis)).chain_id !== chain)
      throw Error("Wrong genesis chain ID.");
    const data = {
      network,
      validators,
      version: m.version,
      digest: hash(genesis),
    };
    if (!local)
      for (const v of validators) {
        await command(
          "founder verification",
          join(bundle, "scripts/init.sh"),
          [network],
          main
            ? { ...environment(v, data), GRPH_PEERS: "" }
            : { ...environment(v, data), GRPH_JOIN_CEREMONY: "1" },
        );
        if (main) {
          v.id = await command("Mainnet peer identity", env.GRPHD, [
            "comet",
            "show-node-id",
            "--home",
            home(v),
          ]);
          for (const [key, value] of [
            ["allow_duplicate_ip", "true"],
            ["addr_book_strict", "false"],
          ])
            await command("peer settings", env.GRPHD, [
              "config",
              "set",
              "config",
              "p2p." + key,
              value,
              "--skip-validate",
              "--home",
              home(v),
            ]);
        }
      }
    persist(data);
    vault[network] = { owners, digest: data.digest, envelope };
    save(vault, password);
    committed = true;
  } finally {
    if (!committed) rmSync(dir, { recursive: true, force: true });
  }
}
