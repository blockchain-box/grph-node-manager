import { createHash } from "node:crypto";
import {
  lstat,
  readdir,
  realpath,
  rm,
  unlink,
  readFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Roots come exclusively from the controller. Never dereference a child link.
export async function inspectLocal(file: string, allowTree: boolean) {
  const path = resolve(file);
  const parent = dirname(path);
  const canonical = await realpath(parent);
  // macOS aliases /var and /tmp to /private.
  if (
    parent !== canonical &&
    !(process.platform === "darwin" && canonical === "/private" + parent)
  )
    throw Error("Resolve linked reset path before continuing: " + path);
  if(path===parent) throw Error("Cannot reset a filesystem root.");
  const root = await lstat(path);
  if (
    root.uid !== process.getuid?.() ||
    (!root.isFile() && !(allowTree && root.isDirectory())) ||
    (root.isFile() && root.nlink !== 1)
  )
    throw Error("Cannot remove linked or unowned dashboard file " + path);
  const digest = createHash("sha256");
  let count = 0;
  const mounts =
    process.platform === "linux" && root.isDirectory()
      ? new Set(
          (await readFile("/proc/self/mountinfo", "utf8"))
            .split("\n")
            .map((line) =>
              line
                .split(" ")[4]
                ?.replace(/\\([0-7]{3})/g, (_, n) =>
                  String.fromCharCode(parseInt(n, 8)),
                ),
            ),
        )
      : new Set<string>();
  const visit = async (entry: string): Promise<void> => {
    const stat = await lstat(entry);
    if (
      stat.dev !== root.dev ||
      mounts.has(entry) ||
      stat.uid !== process.getuid?.()
    )
      throw Error("Unmount or check ownership of " + entry);
    digest.update(
      JSON.stringify([
        entry,
        stat.dev,
        stat.ino,
        stat.ctimeMs,
        stat.size,
        stat.mode,
      ]),
    );
    if (stat.isDirectory()) {
      for (const name of (await readdir(entry)).sort())
        await visit(join(entry, name));
    } else count++;
  };
  if (root.dev !== (await lstat(parent)).dev)
    throw Error("Unmount " + path + " before reset.");
  await visit(path);
  return {
    path,
    directory: root.isDirectory(),
    count,
    fingerprint: digest.digest("hex"),
  };
}

export async function removeLocal(
  file: Awaited<ReturnType<typeof inspectLocal>>,
) {
  const fresh = await inspectLocal(file.path, file.directory);
  if (fresh.fingerprint !== file.fingerprint)
    throw Error("Dashboard files changed. Review remaining resources.");
  if (file.directory) await rm(file.path, { recursive: true });
  else await unlink(file.path);
}
