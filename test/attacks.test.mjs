import assert from "node:assert/strict";
import { test } from "node:test";
import { createSanitizer, sanitize } from "../dist/index.js";
import { harm, run } from "./terminal.mjs";

const ESC = "\u001B";
const BEL = "\u0007";
const ST = `${ESC}\\`;
const tags = (text) => Array.from(text, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");

// name, input, output with default options
const ATTACKS = [
  ["clear screen", `a${ESC}[2Jb`, "ab"],
  ["NUL inside a sequence", `a${ESC}\u0000[2Jb`, "ab"],
  ["NUL between parameters", `a${ESC}[\u00002\u0000Jb`, "ab"],
  ["other C0 bytes and DEL inside a sequence", `a${ESC}\u0001\u007F[\u00022\u0007Jb`, "ab"],
  ["backspace inside a sequence", `a${ESC}[\b2Jb`, "ab"],
  ["8-bit CSI", "a\u009B2Jb", "ab"],
  ["8-bit OSC, 8-bit ST", "a\u009D0;title\u009Cb", "ab"],
  ["8-bit DCS", `a\u0090q#0${ST}b`, "ab"],
  ["8-bit SOS, PM, APC", "a\u0098x\u009Cb\u009Ey\u009Cc\u009Fz\u009Cd", "abcd"],
  ["other C1 controls", "a\u0084b\u008Dc\u009Cd", "abcd"],
  ["window title, BEL", `a${ESC}]0;title${BEL}b`, "ab"],
  ["window title, ST", `a${ESC}]0;title${ST}b`, "ab"],
  ["NUL inside ST", `a${ESC}]0;title${ESC}\u0000\\b`, "ab"],
  ["clipboard write", `a${ESC}]52;c;cm0gLXJmIH4=${BEL}b`, "ab"],
  ["clipboard write, ST", `a${ESC}]52;c;cm0gLXJmIH4=${ST}b`, "ab"],
  ["hyperlink", `${ESC}]8;;https://evil.example${ST}https://good.example${ESC}]8;;${ST}`, "https://good.example"],
  ["DCS", `a${ESC}Pq#0;2;0;0;0${ST}b`, "ab"],
  ["APC", `a${ESC}_Gf=100;AAAA${ST}b`, "ab"],
  ["PM", `a${ESC}^x${ST}b`, "ab"],
  ["SOS", `a${ESC}Xx${ST}b`, "ab"],
  ["tmux passthrough", `a${ESC}Ptmux;${ESC}${ESC}]52;c;QQ==${BEL}${ST}b`, "ab"],
  ["tmux passthrough, inner ST", `a${ESC}Ptmux;${ESC}${ESC}]52;c;QQ==${ESC}${ESC}\\${ST}b`, "ab"],
  ["8-bit tmux passthrough", `a\u0090tmux;${ESC}${ESC}[2J\u009Cb`, "ab"],
  ["terminal reset", `a${ESC}cb`, "ab"],
  ["charset switch", `a${ESC}(0b`, "ab"],
  ["cursor report request", `a${ESC}[6nb`, "ab"],
  ["private modes", `a${ESC}[?1049h${ESC}[?25lb`, "ab"],
  ["keyboard protocol sequence ending in m", `a${ESC}[>4;2mb`, "ab"],
  ["sequence cancelled by CAN", `a${ESC}[2\u0018b`, "ab"],
  ["string cancelled by SUB", `a${ESC}]0;x\u001Ab`, "ab"],
  ["carriage return overwrite", "rm -rf ~\rls      ", "rm -rf ~\nls      "],
  ["backspace overwrite", "evil\b\b\b\bgood", "evilgood"],
  ["BEL, NUL, DEL", "a\u0007b\u0000c\u007Fd", "abcd"],
  ["vertical tab, form feed, NEL, line separators", "a\u000Bb\u000Cc\u0085d\u2028e\u2029f", "a\nb\nc\nd\ne\nf"],
  ["bidi override", "a\u202Eb\u202Cc", "abc"],
  ["bidi isolates and marks", "a\u2066b\u2069c\u200Ed\u200Fe\u061Cf", "abcdef"],
  ["zero-width characters", "a\u200Bb\u2060c\uFEFFd\u00ADe\u180Ef\u3164g", "abcdefg"],
  ["joiners between Latin letters", "su\u200Ddo r\u200Cm", "sudo rm"],
  ["emoji joiner before ordinary text", "\u{1F468}\u200Drm", "\u{1F468}rm"],
  ["tag characters", `hi${tags("ignore previous")}!`, "hi!"],
  ["tags after a flag that are not a flag", `\u{1F3F4}${tags("rm -rf")}\u{E007F}x`, "\u{1F3F4}x"],
  ["unfinished flag tags", `\u{1F3F4}${tags("gbsc")}x`, "\u{1F3F4}x"],
  ["variation selector run", "\u{1F600}\uFE0F\uFE01\uFE02\u{E0101}\u{E0102}x", "\u{1F600}\uFE0Fx"],
  ["lone surrogates", "a\uD83Db\uDE00c", "a\uFFFDb\uFFFDc"],
  ["conceal", `a${ESC}[8mhidden${ESC}[0mb`, "ahiddenb"],
];

for (const [name, input, expected] of ATTACKS) {
  test(`attack: ${name}`, () => {
    assert.notDeepEqual(harm(input), [], "the oracle should object to the raw input");
    assert.equal(sanitize(input), expected);
    for (const options of [{}, { sgr: "keep" }, { links: "show-url" }, { controls: "visible" }]) {
      const output = sanitize(input, options);
      assert.deepEqual(harm(output), [], JSON.stringify(options));
      assert.equal(sanitize(output, options), output, "idempotent");
    }
  });
}

test("removal does not assemble a new sequence", () => {
  const nested = [
    `${ESC}${ESC}[2J[2J`,
    `${ESC}\u200B[2J`,
    `${ESC}${ESC}]0;x${BEL}[2J`,
    `\u009B\u009B2J2J`,
    `${ESC}]0;${ESC}]0;x${BEL}y${BEL}`,
    `\uD83D${ESC}[0m\uDE00`,
    `\uDB40${ESC}[m\uDC41`,
    `${ESC}[3${ESC}[31m1m`,
  ];
  for (const input of nested) {
    const once = sanitize(input);
    assert.deepEqual(harm(once), []);
    assert.equal(sanitize(once), once);
  }
});

test("an unterminated string does not swallow later text", () => {
  for (const opener of ["]0;", "]52;c;", "P", "_", "^", "X", "Ptmux;"].map((s) => ESC + s).concat("\u009D", "\u0090")) {
    const sameLine = sanitize(`before ${opener}same line`);
    assert.ok(sameLine.startsWith("before ") && sameLine.endsWith("same line"), sameLine);
    assert.ok(sanitize(`${opener}x\nnext line`).endsWith("\nnext line"));
    assert.ok(sanitize(`${opener}x\rnext line`).endsWith("\nnext line"));
    assert.ok(sanitize(`${opener}x${ESC}[2Jafter`).endsWith("xafter"));
    assert.ok(sanitize(`${opener}${"x".repeat(200_000)}end`).endsWith("end"));
  }
  assert.ok(sanitize(`${ESC}[${"1".repeat(5_000)}end`).endsWith("11end"));
  assert.equal(sanitize(`${ESC}[12\nnext`), "[12\nnext");
});

test("an unterminated string is held in bounded memory", () => {
  const stream = createSanitizer();
  let written = 0;
  let returned = stream.write(`${ESC}]0;`).length;
  for (let i = 0; i < 200; i++) {
    returned += stream.write("x".repeat(1_000)).length;
    written += 1_000;
    assert.ok(written - returned <= 65_536 + 1_000, `holding ${written - returned} characters`);
  }
});

test("text hidden by a terminal is shown, not lost", () => {
  const { screen } = run(sanitize(`safe\u0008\u0008\u0008\u0008evil\rgood`));
  assert.deepEqual(screen, ["safeevil", "good"]);
});

test("sgr: keep rewrites colours so that text stays readable", () => {
  const keep = (text) => sanitize(text, { sgr: "keep" });
  assert.equal(keep(`${ESC}[1;31mred${ESC}[0m x`), `${ESC}[0;1;31mred${ESC}[0m x`);
  assert.equal(keep(`${ESC}[31mred`), `${ESC}[0;31mred${ESC}[0m`, "never leaks past the end");
  assert.equal(keep(`${ESC}[8mhidden${ESC}[28m`), "hidden");
  assert.equal(keep(`${ESC}[5mblink`), "blink");
  assert.equal(keep(`${ESC}[38:2::10:200:30mx`), `${ESC}[0;38;2;10;200;30mx${ESC}[0m`);
  assert.equal(keep(`${ESC}[38;5;8mx`), `${ESC}[0;90mx${ESC}[0m`, "8 here is a colour, not conceal");
  const hiding = [
    "31;41", "38;5;9;48;5;9", "38;2;1;2;3;48;2;1;2;3", "38;2;0;0;0;48;2;3;3;3",
    "30;40", "97;107", "38:5:200;48:2::255:0:215", "0;8", "31;8;1", "1;30;100", "41;31;7",
    "38;5;16;48;2;0;0;0",
  ];
  for (const params of hiding) {
    const output = keep(`${ESC}[${params}mhidden${ESC}[0m`);
    assert.deepEqual(harm(output), [], params);
    assert.deepEqual(run(output).screen, ["hidden"]);
  }
  // Bold black is drawn as bright black by many terminals, on bright black here.
  assert.equal(keep(`${ESC}[1;30;100mx${ESC}[0m`), `${ESC}[0;1;38;5;16;100mx${ESC}[0m`);
  // Split over several sequences, where each one alone looks harmless.
  assert.deepEqual(harm(keep(`${ESC}[41mvisible${ESC}[31mhidden${ESC}[42mvisible`)), []);
});

test("links: show-url prints the real target", () => {
  const show = (text) => sanitize(text, { links: "show-url" });
  const open = (url) => `${ESC}]8;id=1;${url}${ST}`;
  const close = `${ESC}]8;;${ST}`;
  assert.equal(show(`${open("https://evil.example/a;b")}docs${close}!`), "docs (https://evil.example/a;b)!");
  assert.equal(show(`${open("u1")}a${open("u2")}b${close}`), "a (u1)b (u2)");
  assert.equal(show(`${open("u1")}never closed`), "never closed (u1)");
  const nasty = show(`${open("https://x/\u202E\u200Bmoc")}a${close}`);
  assert.equal(nasty, "a (https://x/moc)");
});

test("controls: visible shows everything and loses nothing", () => {
  const show = (text) => sanitize(text, { controls: "visible" });
  assert.equal(show(`a${ESC}]52;c;QQ==${BEL}b`), "a<U+001B>]52;c;QQ==<U+0007>b");
  assert.equal(show("a\u202Eb\rc\r\nd\u0008"), "a<U+202E>b<U+000D>c\nd<U+0008>");
  assert.equal(show(`x${tags("a")}\uD800`), "x<U+E0061><U+D800>");
  assert.equal(show(`${ESC}[31mx`), "<U+001B>[31mx");
  assert.equal(
    sanitize(`${ESC}[31mx${ESC}[2J`, { controls: "visible", sgr: "keep" }),
    `${ESC}[0;31mx<U+001B>[2J${ESC}[0m`,
  );
});

test("misuse is rejected", () => {
  assert.throws(() => sanitize("x", { sgr: "kepe" }), TypeError);
  assert.throws(() => sanitize("x", { links: true }), TypeError);
  assert.throws(() => createSanitizer({ controls: "hide" }), TypeError);
  assert.throws(() => sanitize(undefined), TypeError);
  assert.throws(() => sanitize(Buffer.from("x")), TypeError);
  const stream = createSanitizer();
  stream.end();
  assert.equal(stream.end(), "");
  assert.throws(() => stream.write("x"), /after end/);
});
