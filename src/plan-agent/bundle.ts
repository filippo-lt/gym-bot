/** Bundles the checker to one .mjs file that runs without node_modules. */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export async function bundleChecker(): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./check-cli.ts", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    write: false,
    logLevel: "silent",
  });
  const [file] = result.outputFiles;
  if (!file) throw new Error("esbuild produced no output");
  return file.text;
}
