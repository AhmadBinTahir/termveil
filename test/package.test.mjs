import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (name) => readFileSync(join(root, name), "utf8");
const ESC = "\u001B";
const API = ["createSanitizer", "inspect", "renderForApproval", "sanitize"];

function cli(args, chunks) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(root, "dist/cli.js"), ...args]);
    const out = [];
    const err = [];
    child.stdout.on("data", (data) => out.push(data));
    child.stderr.on("data", (data) => err.push(data));
    child.stdin.on("error", () => {}); // the CLI may exit before reading
    child.on("error", fail);
    child.on("close", (status) => {
      done({ status, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
    });
    for (const chunk of chunks) child.stdin.write(chunk);
    child.stdin.end();
  });
}

test("ESM, CommonJS and browser builds have the same API", async () => {
  const require = createRequire(import.meta.url);
  const builds = [
    await import("termveil"),
    require("termveil"),
    await import("termveil/browser"),
  ];
  for (const build of builds) {
    assert.deepEqual(Object.keys(build).filter((name) => name !== "default").sort(), API);
    assert.equal(build.sanitize(`a${ESC}\u0000[2Jb`), "ab");
  }
});

test("the core runs with no Node globals", () => {
  const module = { exports: {} };
  vm.runInNewContext(read("dist/index.cjs"), { module, exports: module.exports });
  assert.equal(module.exports.sanitize(`a${ESC}[2J\u202Eb`), "ab");
  assert.equal(module.exports.renderForApproval("a\u200Bb").text, "a<U+200B>b");
  assert.doesNotMatch(read("dist/termveil.browser.js"), /\bimport\b|\brequire\(|\bprocess\b|\bBuffer\b/);
});

test("cli: filters stdin, also when a character is split between chunks", async () => {
  const bytes = Buffer.from(`\u65E5${ESC}[2J\u202E ok\n`);
  const result = await cli([], [bytes.subarray(0, 1), bytes.subarray(1, 5), bytes.subarray(5)]);
  assert.deepEqual(result, { status: 0, stdout: "\u65E5 ok\n", stderr: "" });
  const raw = await cli([], [Buffer.from([0x61, 0x9b, 0x32, 0x4a, 0x0a])]);
  assert.equal(raw.stdout, "a\uFFFD2J\n", "a raw 8-bit CSI byte is invalid UTF-8");
});

test("cli: options", async () => {
  const input = `${ESC}[31mred${ESC}[0m ${ESC}]8;;https://e.example\u0007x${ESC}]8;;\u0007`;
  assert.equal(
    (await cli(["--sgr", "keep", "--links=show-url"], [input])).stdout,
    `${ESC}[0;31mred${ESC}[0m x (https://e.example)`,
  );
  assert.equal((await cli(["--controls", "visible"], ["a\u0008"])).stdout, "a<U+0008>");
  assert.equal((await cli(["--version"], [])).stdout.trim(), JSON.parse(read("package.json")).version);
  assert.match((await cli(["--help"], [])).stdout, /^Usage:/);
});

test("cli: inspect exits with 1 when it finds something", async () => {
  const found = await cli(["inspect"], [`ok\nab${ESC}[2J\n`]);
  assert.equal(found.status, 1);
  assert.equal(found.stdout, "2:3  csi  Control sequence that erases part or all of the screen\n");
  assert.deepEqual(await cli(["inspect"], ["fine\n"]), { status: 0, stdout: "", stderr: "" });
  assert.equal(JSON.parse((await cli(["inspect", "--json"], ["\b"])).stdout)[0].kind, "backspace");
});

test("cli: bad usage exits with 2 and does not echo raw controls", async () => {
  for (const args of [["--sgr", "maybe"], ["nonsense"], ["--json"], [`--${ESC}[2J`]]) {
    const { status, stdout, stderr } = await cli(args, []);
    assert.equal(status, 2);
    assert.equal(stdout, "");
    assert.ok(stderr.length > 1 && !stderr.includes(ESC));
  }
});

test("repository files contain escapes, never raw invisible characters", () => {
  const skip = new Set(["node_modules", ".git"]);
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath ?? entry.path, entry.name))
    .filter((path) => !path.slice(root.length).split(/[\\/]/).some((part) => skip.has(part)));
  assert.ok(files.length > 15);
  const raw = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
  for (const path of files) {
    const text = readFileSync(path, "utf8").replace(/\r?\n/g, "").replaceAll("\t", "");
    assert.ok(!raw.test(text), `${path} has a raw invisible character`);
  }
});
