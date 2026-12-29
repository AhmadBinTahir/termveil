// A minimal terminal used as the test oracle. It shares no code or tables with
// src/. It follows the state layout of the published DEC parser description
// (ground, escape, escape intermediate, CSI, string) and records the EFFECT of
// everything it is sent, so tests can ask "what would this do?" instead of
// comparing strings with the implementation under test.

const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

// Terminals differ. Output must be harmless on all of these.
export const PROFILES = [
  { name: "8-bit controls on, BEL ends OSC only", c1: true, belEndsAll: false },
  { name: "8-bit controls on, BEL ends any string", c1: true, belEndsAll: true },
  { name: "8-bit controls ignored", c1: false, belEndsAll: false },
];

const PALETTE = "000000 cd0000 00cd00 cdcd00 0000ee cd00cd 00cdcd e5e5e5 7f7f7f ff0000 00ff00 ffff00 5c5cff ff00ff 00ffff ffffff"
  .split(" ")
  .map((rgb) => [0, 2, 4].map((at) => parseInt(rgb.slice(at, at + 2), 16)));

function paletteRgb(n) {
  if (n < 16) return PALETTE[n];
  if (n > 231) return Array(3).fill((n - 232) * 10 + 8);
  const steps = [0, 95, 135, 175, 215, 255];
  return [Math.trunc((n - 16) / 36), Math.trunc((n - 16) / 6) % 6, (n - 16) % 6].map((i) => steps[i]);
}

export function run(text, profile = PROFILES[0]) {
  const effects = [];
  const cells = new Map();
  const freshPen = () => ({ conceal: false, blink: false, fg: null, bg: null });
  let pen = freshPen();
  let row = 0;
  let column = 0;
  let mode = "ground";
  let params = "";
  let stringType = "";
  let body = "";
  const hidden = [];

  const effect = (name) => effects.push(name);

  function draw(ch) {
    const key = `${row},${column}`;
    if (cells.has(key)) effect("overwrites text");
    cells.set(key, ch);
    column++;
    if (ch.trim() === "") return;
    if (pen.conceal) hidden.push(`concealed ${hex(ch.codePointAt(0))}`);
    if (pen.blink) hidden.push("blinking text");
    if (pen.fg && pen.bg) {
      const distance = Math.hypot(...pen.fg.map((value, i) => value - pen.bg[i]));
      if (distance < 25) hidden.push(`text in its own background colour ${pen.fg}/${pen.bg}`);
    }
  }

  function control(cp) {
    if (cp === 0x0a) {
      row++;
      column = 0; // the tty driver adds the CR
    } else if (cp === 0x09) column = (Math.trunc(column / 8) + 1) * 8;
    else if (cp === 0x0d) {
      column = 0;
      effect("carriage return");
    } else if (cp === 0x08) {
      column = Math.max(0, column - 1);
      effect("backspace");
    } else effect(`control ${hex(cp)}`);
  }

  function selectGraphics() {
    const queue = params.replaceAll(":", ";").split(";").map(Number);
    while (queue.length) {
      const n = queue.shift();
      if (n === 0) pen = freshPen();
      if (n === 5 || n === 6) pen.blink = true;
      if (n === 25) pen.blink = false;
      if (n === 8) pen.conceal = true;
      if (n === 28) pen.conceal = false;
      if (n === 39) pen.fg = null;
      if (n === 49) pen.bg = null;
      for (const [base, slot, offset] of [[30, "fg", 0], [40, "bg", 0], [90, "fg", 8], [100, "bg", 8]]) {
        if (n >= base && n < base + 8) pen[slot] = PALETTE[n - base + offset];
      }
      if (n === 38 || n === 48) {
        const type = queue.shift();
        const colour = type === 5 ? paletteRgb(queue.shift()) : queue.splice(0, 3);
        pen[n === 38 ? "fg" : "bg"] = colour;
      }
    }
  }

  function finishCsi(final) {
    mode = "ground";
    if (final === "m" && /^[0-9;:]*$/.test(params)) selectGraphics();
    else effect(`CSI ${params}${final}`);
  }

  function finishString() {
    mode = "ground";
    effect(`${stringType} ${body.slice(0, 40)}`);
  }

  function openString(type) {
    mode = "string";
    stringType = type;
    body = "";
  }

  function c1(code) {
    const strings = { 0x90: "DCS", 0x98: "SOS", 0x9d: "OSC", 0x9e: "PM", 0x9f: "APC" };
    if (code === 0x9b) {
      mode = "csi";
      params = "";
    } else if (strings[code]) openString(strings[code]);
    else {
      mode = "ground";
      if (code !== 0x9c) effect(`C1 ${hex(code)}`);
    }
  }

  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === 0x1b) {
      if (mode === "string") finishString();
      mode = "escape";
      effect("escape started");
      params = "";
      continue;
    }
    if (cp === 0x18 || cp === 0x1a) {
      mode = "ground";
      effect("cancel");
      continue;
    }
    if (cp >= 0x80 && cp < 0xa0) {
      if (!profile.c1) continue;
      effect("C1 control");
      if (mode === "string") finishString();
      c1(cp);
      continue;
    }
    if (mode === "string") {
      if (cp === 7 && (profile.belEndsAll || stringType === "OSC")) finishString();
      else body += ch;
      continue;
    }
    if (cp < 0x20) {
      control(cp); // executed even in the middle of a sequence
      continue;
    }
    if (cp === 0x7f) {
      effect("DEL");
      continue;
    }
    if (mode === "escape") {
      if (cp < 0x30) {
        mode = "intermediate";
        continue;
      }
      if (cp >= 0x40 && cp < 0x60) c1(cp + 0x40);
      else {
        mode = "ground";
        effect(`ESC ${ch}`);
      }
      // An SGR is judged by what it does to the text, not for being a sequence.
      if (mode === "csi") effects.pop();
      continue;
    }
    if (mode === "intermediate") {
      if (cp >= 0x30) {
        mode = "ground";
        effect(`ESC charset ${ch}`);
      }
      continue;
    }
    if (mode === "csi") {
      if (cp >= 0x40 && cp < 0x7f) finishCsi(ch);
      else if (cp < 0x40) params += ch;
      else {
        mode = "ground";
        draw(ch);
      }
      continue;
    }
    draw(ch);
  }
  if (mode !== "ground") effect(`stream ends inside ${mode}`);

  const lines = [];
  for (const [key, ch] of cells) {
    const [r, c] = key.split(",").map(Number);
    lines[r] ??= [];
    lines[r][c] = ch;
  }
  const screen = Array.from({ length: row + 1 }, (_, r) =>
    Array.from(lines[r] ?? [], (ch) => ch ?? " ").join(""),
  );
  return { effects, hidden, screen, pen };
}

// Invisible characters are judged with the Unicode tables of the host, not
// with the ranges in src/unicode.ts.
const IGNORABLE = /^[\p{Default_Ignorable_Code_Point}\p{Cf}]$/u;
const VISIBLE_FORMAT = /^[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}\u{13430}-\u{1343F}]$/u;
const FLAGS = ["gbeng", "gbsct", "gbwls"].map(
  (name) => "\u{1F3F4}" + String.fromCodePoint(...Array.from(name, (c) => 0xe0000 + c.charCodeAt(0)), 0xe007f),
);
const ORDINARY = /^[\u200C\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u180B-\u180F]$/u;

/** Invisible characters in `text` that no ordinary spelling accounts for. */
export function strayInvisibles(text) {
  for (const flag of FLAGS) text = text.replaceAll(flag, "\u{1F3F4}");
  const stray = [];
  if (/\p{Emoji}[\u{1F3FB}-\u{1F3FF}\uFE0F]?\u200D(?!\p{Extended_Pictographic})/u.test(text)) {
    stray.push("dangling emoji joiner");
  }
  let previousInvisible = true;
  let previous = "";
  for (const ch of text) {
    const invisible = IGNORABLE.test(ch) && !VISIBLE_FORMAT.test(ch);
    const joinsEmoji = ch === "\u200D"; // may follow U+FE0F, as in the rainbow flag
    const keycap = ch === "\uFE0F" && /^[0-9#*]$/.test(previous);
    const afterAscii = previous <= "\u007F" && !keycap;
    if (invisible && (!ORDINARY.test(ch) || afterAscii || (previousInvisible && !joinsEmoji))) {
      stray.push(hex(ch.codePointAt(0)));
    }
    previousInvisible = invisible;
    previous = ch;
  }
  return stray;
}

/** Everything wrong with printing `text`, over all profiles. Empty means inert. */
export function harm(text) {
  const problems = [];
  for (const profile of PROFILES) {
    const { effects, hidden, pen } = run(text, profile);
    problems.push(...effects, ...hidden);
    if (pen.fg || pen.bg || pen.conceal) problems.push("colour leaks past the end");
  }
  problems.push(...strayInvisibles(text).map((name) => `invisible ${name}`));
  if (!text.isWellFormed()) problems.push("lone surrogate");
  return [...new Set(problems)];
}
