import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...parts) => join(root, ...parts);
const { version } = JSON.parse(readFileSync(at("package.json"), "utf8"));

rmSync(at("dist"), { recursive: true, force: true });

// charset "ascii" keeps every invisible character escaped in the output too.
const core = {
  absWorkingDir: root,
  entryPoints: ["src/index.ts"],
  bundle: true,
  charset: "ascii",
  target: "es2022",
  logLevel: "warning",
};
await build({ ...core, format: "esm", platform: "neutral", outfile: "dist/index.js" });
await build({ ...core, format: "cjs", platform: "neutral", outfile: "dist/index.cjs" });
await build({
  ...core,
  format: "esm",
  platform: "browser",
  minify: true,
  outfile: "dist/termveil.browser.js",
  banner: { js: `/* termveil ${version} | MIT | Ahmad Bin Tahir */` },
});
await build({
  ...core,
  entryPoints: ["src/cli.ts"],
  format: "esm",
  platform: "node",
  target: "node20",
  outfile: "dist/cli.js",
  external: ["./index.js"],
  define: { TERMVEIL_VERSION: JSON.stringify(version) },
});

// Declarations: index.d.ts is self-contained, so the CommonJS copy is exact.
const tsPackage = createRequire(import.meta.url).resolve("typescript/package.json");
const tsBin = JSON.parse(readFileSync(tsPackage, "utf8")).bin.tsc;
execFileSync(process.execPath, [join(dirname(tsPackage), tsBin), "-p", at("tsconfig.types.json")], {
  stdio: "inherit",
});
for (const extra of ["engine", "messages", "sgr", "unicode"]) {
  rmSync(at("dist", `${extra}.d.ts`), { force: true });
}
copyFileSync(at("dist/index.d.ts"), at("dist/index.d.cts"));
