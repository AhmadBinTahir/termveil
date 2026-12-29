import assert from "node:assert/strict";
import { test } from "node:test";
import { createSanitizer, inspect, renderForApproval, sanitize } from "../dist/index.js";

const ESC = "\u001B";
const OPTIONS = [];
for (const sgr of ["strip", "keep"]) {
  for (const links of ["strip", "show-url"]) {
    for (const controls of ["remove", "visible"]) OPTIONS.push({ sgr, links, controls });
  }
}

const SAMPLES = [
  `a${ESC}\u0000[2Jb${ESC}[1;31mred${ESC}[8mhid${ESC}[0m`,
  `x${ESC}]8;;https://e.example/\u{1F600}${ESC}\\link${ESC}]8;;\u0007y`,
  `${ESC}Ptmux;${ESC}${ESC}]52;c;QQ==\u0007${ESC}\\z\u009B3Jq\u0090w\u009Ce`,
  `a\r\nb\rc\r\r\nd\u0008\u0085e\r`,
  `\u{1F468}\u200D\u{1F469}\u200D \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}\u{1F3F4}\u{E0067}x`,
  `\uD83D${ESC}[m\uDE00\uD83D`,
  `\u0645\u06CC\u200C\u062E \u202Eabc\u202C ${ESC}]0;never ends`,
  `${ESC}_abc${ESC}\u0000\\d${ESC}]0;t${ESC}[31mred${ESC}`,
];

test("streaming equals whole-string output at every split point", () => {
  for (const sample of SAMPLES) {
    for (const options of OPTIONS) {
      const whole = sanitize(sample, options);
      for (let at = 0; at <= sample.length; at++) {
        const stream = createSanitizer(options);
        const parts = stream.write(sample.slice(0, at)) + stream.write(sample.slice(at)) + stream.end();
        assert.equal(parts, whole, `split at ${at} of ${JSON.stringify(sample)}`);
      }
      const stream = createSanitizer(options);
      let single = "";
      for (let at = 0; at < sample.length; at++) single += stream.write(sample[at]);
      assert.equal(single + stream.end(), whole, "one code unit at a time");
    }
  }
});

test("ordinary text is returned at once", () => {
  const stream = createSanitizer();
  assert.equal(stream.write("hello "), "hello ");
  assert.equal(stream.write("\u65E5"), "\u65E5");
});

// Quadratic work would make 8 times the input take about 64 times as long. The
// absolute bound keeps garbage collection on small inputs from failing the test.
test("running time is linear on hostile shapes", () => {
  const shapes = {
    "bare escapes": ESC,
    "unterminated strings": `${ESC}]0;`,
    "unterminated CSI": `${ESC}[1;`,
    "one unterminated string": "x",
    "tmux escape pairs": `${ESC}${ESC}`,
    "links": `${ESC}]8;;https://e.example\u0007x`,
    "colours": `${ESC}[31;42mx`,
    "joiners": "\u200D",
    "flag starts": "\u{1F3F4}\u{E0067}",
    "zero-width": "\u200B",
    "carriage returns": "\r",
    "newlines": "\n",
    "short blank runs": "   \n x",
    "surrogate halves": "\uD83D",
  };
  const prefixes = { "one unterminated string": `${ESC}]0;`, "tmux escape pairs": `${ESC}Ptmux;` };
  const jobs = {
    sanitize: (text) => sanitize(text, { sgr: "keep", links: "show-url" }),
    inspect,
    renderForApproval,
  };
  const time = (job, text) => {
    let best = Infinity;
    for (let i = 0; i < 2; i++) {
      const start = performance.now();
      job(text);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  for (const [name, unit] of Object.entries(shapes)) {
    const make = (length) => (prefixes[name] ?? "") + unit.repeat(length / unit.length) + "end";
    for (const [jobName, job] of Object.entries(jobs)) {
      const small = Math.max(time(job, make(20_000)), 2);
      const large = time(job, make(160_000));
      assert.ok(large < small * 30 || large < 1_000, `${jobName}, ${name}: ${small.toFixed(1)} ms, then ${large.toFixed(1)} ms`);
    }
  }
});
