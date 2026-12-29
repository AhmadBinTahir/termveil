#!/usr/bin/env node
import { once } from "node:events";
import { parseArgs } from "node:util";
import { createSanitizer, inspect, type SanitizeOptions } from "./index.js";

declare const TERMVEIL_VERSION: string;

const HELP = `Usage:
  command | termveil [options]       print stdin with everything unsafe removed
  command | termveil inspect [--json]  list what is unsafe; exit status 1 if anything is

Options:
  --sgr strip|keep            colours and styles (default: strip)
  --links strip|show-url      print the real target of hyperlinks (default: strip)
  --controls remove|visible   show unsafe characters as <U+XXXX> (default: remove)
  --json                      with inspect: print findings as JSON
  -h, --help
  -v, --version
`;

async function* readStdin(): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8");
  for await (const chunk of process.stdin) yield decoder.decode(chunk as Uint8Array, { stream: true });
  yield decoder.decode();
}

async function print(text: string): Promise<void> {
  if (text && !process.stdout.write(text)) await once(process.stdout, "drain");
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      sgr: { type: "string" },
      links: { type: "string" },
      controls: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    await print(HELP);
    return 0;
  }
  if (values.version) {
    await print(`${TERMVEIL_VERSION}\n`);
    return 0;
  }
  if (positionals.length > 1 || (positionals.length === 1 && positionals[0] !== "inspect")) {
    throw new TypeError("termveil reads stdin; the only command is \"inspect\" (see --help)");
  }

  if (positionals[0] === "inspect") {
    let input = "";
    for await (const text of readStdin()) input += text;
    const findings = inspect(input);
    if (values.json) await print(`${JSON.stringify(findings, null, 2)}\n`);
    else {
      let line = 1;
      let lineStart = 0;
      let at = 0;
      for (const finding of findings) {
        for (; at < finding.index; at++) {
          if (input.charCodeAt(at) === 10) {
            line++;
            lineStart = at + 1;
          }
        }
        const where = `${line}:${finding.index - lineStart + 1}`;
        await print(`${where}  ${finding.kind}  ${finding.message}\n`);
      }
    }
    return findings.length > 0 ? 1 : 0;
  }

  if (values.json) throw new TypeError("--json only applies to inspect");
  // createSanitizer validates the values.
  const sanitizer = createSanitizer({
    ...(values.sgr !== undefined && { sgr: values.sgr }),
    ...(values.links !== undefined && { links: values.links }),
    ...(values.controls !== undefined && { controls: values.controls }),
  } as SanitizeOptions);
  for await (const text of readStdin()) await print(sanitizer.write(text));
  await print(sanitizer.end());
  return 0;
}

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  // The reader went away, as in `termveil | head`.
  process.exit(error.code === "EPIPE" ? 0 : 2);
});

main().then(
  (status) => {
    process.exitCode = status;
  },
  (error: unknown) => {
    // Arguments can come from elsewhere too, so do not echo them raw.
    const text = error instanceof Error ? error.message : String(error);
    const veil = createSanitizer({ controls: "visible" });
    process.stderr.write(`${veil.write(text)}${veil.end()}\n`);
    process.exitCode = 2;
  },
);
