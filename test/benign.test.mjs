import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect, sanitize } from "../dist/index.js";

const tags = (text) => Array.from(text, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");

const BENIGN = {
  "plain text, tabs, newlines": "a\tb\n\n  c ~!@#$%^&*()\n",
  "literal backslash escapes": "\\u001b[2J \\x1b ^[[0m",
  "accents, precomposed and combining": "caf\u00E9 cafe\u0301 a\u0323\u0302",
  "emoji ZWJ family": "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}",
  "emoji with skin tone and ZWJ": "\u{1F469}\u{1F3FD}\u200D\u{1F4BB} \u{1F9D1}\u{1F3FB}\u200D\u{1F91D}\u200D\u{1F9D1}\u{1F3FF}",
  "rainbow and pirate flags": "\u{1F3F3}\uFE0F\u200D\u{1F308} \u{1F3F4}\u200D\u2620\uFE0F",
  "heart on fire": "\u2764\uFE0F\u200D\u{1F525}",
  "keycaps and text style": "1\uFE0F\u20E3 #\uFE0F\u20E3 \u2714\uFE0E",
  "regional flags": "\u{1F1F5}\u{1F1F0} \u{1F1EC}\u{1F1E7}",
  "flags of Scotland, England, Wales": ["gbsct", "gbeng", "gbwls"]
    .map((name) => `\u{1F3F4}${tags(name)}\u{E007F}`)
    .join(" "),
  "Persian with ZWNJ": "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645",
  "Persian abbreviation with a final ZWJ": "\u06F1\u06F4\u06F0\u06F0 \u0647\u200D.\u0634",
  "Arabic with vowel marks": "\u0627\u0644\u0633\u0651\u064E\u0644\u0627\u0645\u064F \u0639\u0644\u064A\u0643\u0645",
  "Urdu": "\u0627\u0631\u062F\u0648 \u0632\u0628\u0627\u0646",
  "Hebrew with points": "\u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD",
  "Hindi conjunct control": "\u0915\u094D\u200D\u0937 \u0915\u094D\u200C\u0937",
  "Bengali ya-phalaa": "\u09B0\u200D\u09CD\u09AF",
  "Sinhala": "\u0DC1\u0DCA\u200D\u0DBB\u0DD3",
  "Mongolian": "\u182E\u1823\u1829\u182D\u1823\u182F\u180B",
  "CJK, wide space, ideographic variation": "\u65E5\u672C\u8A9E\u3000\u845B\u{E0100}",
  "Korean, Thai": "\uD55C\uAD6D\uC5B4 \u0E44\u0E17\u0E22",
  "box drawing and private-use icons": "\u250C\u2500\u2510 \uE0B0",
  "no-break space": "10\u00A0km",
};

for (const [name, text] of Object.entries(BENIGN)) {
  test(`benign: ${name}`, () => {
    for (const options of [{}, { sgr: "keep" }, { links: "show-url" }, { controls: "visible" }]) {
      assert.equal(sanitize(text, options), text);
    }
    assert.deepEqual(inspect(text), []);
  });
}

test("benign: CRLF is a newline", () => {
  assert.equal(sanitize("a\r\nb\r\n"), "a\nb\n");
  assert.deepEqual(inspect("a\r\nb\r\n"), []);
});

test("every default-ignorable character of the host's Unicode tables is handled", () => {
  const ignorable = /^\p{Default_Ignorable_Code_Point}$/u;
  const missed = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const ch = String.fromCodePoint(cp);
    if (ignorable.test(ch) && sanitize(`a${ch}b`) !== "ab") missed.push(cp.toString(16));
  }
  assert.deepEqual(missed, []);
});

test("every letter, mark, number, punctuation mark and symbol is kept", () => {
  const visible = /^(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}]$/u;
  let text = "";
  for (let cp = 0x20; cp <= 0x10ffff; cp++) {
    const ch = String.fromCodePoint(cp);
    if (visible.test(ch)) text += ch;
  }
  assert.ok(sanitize(text) === text);
});
