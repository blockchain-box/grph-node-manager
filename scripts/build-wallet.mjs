import { build } from "esbuild";
import { copyFile } from "node:fs/promises";

// Bundle the reviewed browser connector with the current enrollment implementation.
await build({
  entryPoints: ["scripts/alchemy.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  outfile: "dist/alchemy.js",
});
await copyFile("scripts/alchemy.d.ts", "dist/alchemy.d.ts");

await build({
  entryPoints: ["scripts/panel.jsx"],
  loader: {".css":"text"},
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  external: ["react","./alchemy.js"],
  outfile: "dist/panel.js",
});
await copyFile("scripts/panel.d.ts", "dist/panel.d.ts");
