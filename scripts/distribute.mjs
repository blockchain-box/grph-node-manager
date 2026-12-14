// Run from the manager checkout. The default consumes an already published version.
// --archive is only for rehearsing an unpublished build in the two applications.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const sdk = fileURLToPath(new URL("../", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const write = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const { name, version } = read(join(sdk, "package.json"));
const github = process.argv[2] === "--github";
const archive = "grph-net-node-manager-" + version + ".tgz";
const spec = github
  ? "https://github.com/blockchain-box/grph-node-manager/releases/download/v" +
    version +
    "/" +
    archive
  : name + "@" + version;
const staged = process.argv[2] === "--archive";
if (process.argv.length !== (staged || github ? 3 : 2))
  throw Error("Usage: node scripts/distribute.mjs [--archive|--github]");
const file = "vendor/" + archive;
const checksum = (path) =>
  "sha512-" + createHash("sha512").update(readFileSync(path)).digest("base64");
if (staged)
  execFileSync(npm, ["pack", "--silent"], { cwd: sdk, stdio: "inherit" });
const integrity = checksum(join(sdk, archive));
if (github) {
  const response = await fetch(spec);
  if (
    !response.ok ||
    "sha512-" +
      createHash("sha512")
        .update(Buffer.from(await response.arrayBuffer()))
        .digest("base64") !==
      integrity
  )
    throw Error(
      "GitHub release does not match the reviewed archive. No consumers changed.",
    );
} else if (!staged) {
  const published = JSON.parse(
    execFileSync(
      npm,
      ["view", spec, "dist.integrity", "--json", "--prefer-online"],
      { cwd: sdk, encoding: "utf8" },
    ),
  );
  if (published !== integrity)
    throw Error(
      "Published package differs from the reviewed archive. No consumers changed.",
    );
}

for (const project of ["graphene-node", "grph-deployment"]) {
  const cwd = join(sdk, "..", project);
  const pkg = read(join(cwd, "package.json"));
  const previous = pkg.dependencies[name].match(
    /^file:(vendor\/grph-net-node-manager-[\d.]+\.tgz)$/,
  )?.[1];
  if (staged) {
    mkdirSync(join(cwd, "vendor"), { recursive: true });
    copyFileSync(join(sdk, archive), join(cwd, file));
  }
  // npm may reuse a local tarball with the same version. Force fresh resolution.
  const path = join(cwd, "package-lock.json");
  const original = readFileSync(path);
  const lock = JSON.parse(original);
  const key = "node_modules/" + name;
  delete lock.packages[key];
  write(path, lock);
  try {
    execFileSync(
      npm,
      [
        "install",
        "--save-exact",
        "--ignore-scripts",
        "--no-fund",
        "--no-audit",
        staged ? "file:./" + file : spec,
      ],
      { cwd, stdio: "inherit" },
    );
    const entry = read(path).packages[key];
    if (
      entry.integrity !== integrity ||
      (!staged && !/^https?:/.test(entry.resolved))
    ) {
      throw Error("Unexpected lockfile source or integrity for " + spec);
    }
  } catch (error) {
    write(join(cwd, "package.json"), pkg);
    // Restore the original lockfile on a failed install.
    writeFileSync(path, original);
    throw error;
  }
  if (project === "graphene-node") {
    const list = join(cwd, "participant/kit-files.json");
    const files = read(list).filter((f) => f !== previous && f !== file);
    write(list, staged ? [...files, file] : files);
  }
  if (previous && (!staged || previous !== file))
    rmSync(join(cwd, previous), { force: true });
}
