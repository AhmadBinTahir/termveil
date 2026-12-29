import assert from "node:assert/strict";
import { test } from "node:test";
import { createSanitizer, inspect, renderForApproval, sanitize } from "../dist/index.js";
import { harm, run } from "./terminal.mjs";

// Reproduce a failure with TERMVEIL_SEED=<seed from the message>.
const SEED = Number(process.env.TERMVEIL_SEED ?? 20260101);
const CASES = Number(process.env.TERMVEIL_CASES ?? 1_500);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const ESC = "\u001B";
const TOKENS = [
  ESC, ESC, ESC, "[", "[", "]", "P", "_", "^", "X", "\\", "(", "#", "c", "m", "m", "J", "H", ";", ":", "?",
  "0", "1", "2", "8", "31", "41", "38;5;", "48;2;", "8;;", "52;c;", "tmux;", `${ESC}[`, `${ESC}]`, `${ESC}\\`,
  `${ESC}[31;41m`, `${ESC}[8m`, `${ESC}[0m`, `${ESC}[7m`, `${ESC}[1m`, `${ESC}]8;;http://a.b\u0007`, `${ESC}]8;;\u0007`,
  `${ESC}Ptmux;${ESC}`, `${ESC}[38:2::1:2:3m`, `${ESC}[48;5;0m`, `${ESC}[37m`, `${ESC}[107m`,
  "\u0000", "\u0007", "\b", "\r", "\r\n", "\n", "\t", "\u000B", "\u0018", "\u001A", "\u007F",
  "\u0085", "\u0090", "\u0098", "\u009B", "\u009C", "\u009D", "\u009F",
  "\u200B", "\u200C", "\u200D", "\u200D", "\u202E", "\u2066", "\u200F", "\uFEFF", "\uFE0F", "\uFE00", "\u{E0100}",
  "\u{1F3F4}", "\u{E0067}", "\u{E0062}", "\u{E0073}", "\u{E0063}", "\u{E0074}", "\u{E007F}",
  "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
  "\uD83D", "\uDE00", "\uDB40", "\uDC41", "\u{1F468}", "\u{1F3FD}", "\u2764", "\u0645", "\u05D0", "\u0915\u094D",
  "\u65E5", "\u00E9", "\u0301", "\u00A0", "\u2028", "a", "bc", " ", "sudo ", "<U+200B>",
];

function randomText(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  let text = "";
  for (let n = 1 + Math.floor(random() * 14); n > 0; n--) {
    text += random() < 0.05 ? String.fromCharCode(Math.floor(random() * 0x10000)) : pick(TOKENS);
  }
  return text;
}

const ALL_OPTIONS = ["strip", "keep"].flatMap((sgr) =>
  ["strip", "show-url"].flatMap((links) =>
    ["remove", "visible"].map((controls) => ({ sgr, links, controls })),
  ),
);

const labels = /<(U\+[0-9A-F]{4,6})>/g;
const unveil = (text) => text.replace(labels, (_, name) => String.fromCodePoint(parseInt(name.slice(2), 16)));

test(`fuzz: output is inert, stable and stream-independent (seed ${SEED}, ${CASES} cases)`, () => {
  const random = mulberry32(SEED);
  let hostile = 0;
  for (let i = 0; i < CASES; i++) {
    const input = randomText(random);
    const context = `seed ${SEED}, case ${i}: ${JSON.stringify(input)}`;
    if (harm(input).length > 0) hostile++;

    for (const options of ALL_OPTIONS) {
      const where = `${context} ${JSON.stringify(options)}`;
      const output = sanitize(input, options);
      assert.deepEqual(harm(output), [], where);
      assert.equal(sanitize(output, options), output, `idempotent: ${where}`);

      const stream = createSanitizer(options);
      let streamed = "";
      for (let at = 0; at < input.length; ) {
        const size = 1 + Math.floor(random() * 4);
        streamed += stream.write(input.slice(at, at + size));
        at += size;
      }
      assert.equal(streamed + stream.end(), output, `streaming: ${where}`);
    }

    const findings = inspect(input);
    assert.equal(
      findings.length === 0,
      sanitize(input) === input.replaceAll("\r\n", "\n"),
      `inspect agrees with sanitize: ${context}`,
    );
    let end = 0;
    for (const { index, length, message, codepoints } of findings) {
      assert.ok(index >= end && length > 0 && index + length <= input.length, `ranges: ${context}`);
      assert.ok(codepoints.length > 0);
      assert.deepEqual(harm(message), [], context);
      end = index + length;
    }

    const approval = renderForApproval(input);
    assert.deepEqual(harm(approval.text), [], context);
    assert.ok(!/[\u200C\u200D\uFE00-\uFE0F\u00A0]/.test(approval.text), context);

    // Nothing is lost in visible mode: the labels turn back into the input.
    if (!input.includes("<U+")) {
      const visible = sanitize(input, { controls: "visible" });
      assert.equal(unveil(visible), input.replaceAll("\r\n", "\n"), `visible: ${context}`);
    }
  }
  assert.ok(hostile > CASES / 2, `only ${hostile} inputs would have harmed a terminal`);
});

test("fuzz: every line of the input still reaches the screen", () => {
  const random = mulberry32(SEED + 1);
  for (let i = 0; i < CASES; i++) {
    const before = randomText(random);
    const after = randomText(random);
    const text = `${before}\nMARK\n${after}`;
    for (const options of ALL_OPTIONS) {
      const { screen } = run(sanitize(text, options));
      assert.ok(screen.includes("MARK"), `seed ${SEED + 1}, case ${i}: ${JSON.stringify(text)}`);
    }
  }
});
