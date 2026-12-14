// Maintainers only. Build the two browser exports from an approved Alchemy SDK build.
import { build } from "esbuild";
import { resolve } from "node:path";
if (!process.argv[2]) throw Error("Supply the built Alchemy connect entry point");
await build({
  stdin: {
    contents: `export {createAlchemyProvider, localWalletRelayUrl} from ${JSON.stringify(resolve(process.argv[2]))};`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "eof",
  outfile: "scripts/connector.js",
});
