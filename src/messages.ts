import { codePointLabel, linkTarget, oscNumber, stringBody } from "./engine.js";
import type { FindingKind } from "./index.js";

const CSI_EFFECTS: Readonly<Record<string, string>> = {
  J: "erases part or all of the screen",
  K: "erases part of the line",
  X: "erases characters",
  P: "deletes characters",
  L: "inserts lines, pushing text down",
  M: "deletes lines",
  S: "scrolls the screen",
  T: "scrolls the screen",
  r: "changes the scrolling region",
  h: "switches on a terminal mode",
  l: "switches off a terminal mode",
  n: "asks the terminal to type a reply into the program's input",
  c: "asks the terminal to type a reply into the program's input",
  t: "moves, resizes or queries the window",
};

const NAMES: Readonly<Partial<Record<FindingKind, string>>> = {
  dcs: "Device control string (DCS)",
  apc: "Application command (APC)",
  pm: "Privacy message (PM)",
  sos: "SOS control string",
  bidi: "Bidirectional control: can make text display in a different order than it is stored",
  "zero-width": "Invisible character",
  "variation-selector": "Variation selector with nothing it applies to: can carry hidden data",
  "lone-surrogate": "Half of a surrogate pair: not valid Unicode text",
  "carriage-return": "Carriage return: later text would overwrite the start of the line",
  backspace: "Backspace: later text would overwrite earlier text",
  "line-separator": "Unusual line break",
  "unusual-space": "Blank character that is not an ordinary space",
  sgr: "Colour or text style change",
  "sgr-conceal": "Style change that hides the text after it (SGR 8)",
  "sgr-low-contrast": "Colour change that makes text blend into its background",
  "incomplete-escape": "Start of an escape sequence that never completes",
};

export function describe(
  kind: FindingKind,
  raw: string,
  inert: (text: string) => string,
): string {
  const quote = (text: string): string =>
    JSON.stringify(inert(text.slice(0, 120)) + (text.length > 120 ? "..." : ""));
  switch (kind) {
    case "osc-link": {
      const target = linkTarget(raw);
      return target ? `Hyperlink (OSC 8) to ${quote(target)}` : "End of a hyperlink (OSC 8)";
    }
    case "osc-clipboard":
      return "Clipboard access (OSC 52): can replace or read what is on the clipboard";
    case "osc": {
      const number = oscNumber(raw);
      if (number === "0" || number === "1" || number === "2") {
        return `Changes the window title to ${quote(stringBody(raw).slice(2))}`;
      }
      return `Operating system command (OSC ${number || "without a number"})`;
    }
    case "dcs":
      if (stringBody(raw).startsWith("tmux;")) {
        return "tmux passthrough: carries an escape sequence to the outer terminal";
      }
      break;
    case "csi": {
      const final = raw.slice(-1);
      const effect =
        CSI_EFFECTS[final] ??
        (/^[A-Hadefsu`]$/.test(final) ? "moves the cursor" : "controls the terminal");
      return `Control sequence that ${effect}`;
    }
    case "escape":
      return raw.endsWith("c") ? "Escape sequence that resets the terminal" : "Escape sequence";
    case "control":
      return raw.length > 1
        ? `Control characters (${raw.length} in a row, starting with ${codePointLabel(raw.charCodeAt(0))})`
        : `Control character ${codePointLabel(raw.charCodeAt(0))}`;
    case "tag": {
      const hidden = Array.from(raw, (ch) => (ch.codePointAt(0) ?? 0) - 0xe0000)
        .filter((code) => code >= 0x20 && code < 0x7f)
        .map((code) => String.fromCharCode(code))
        .join("");
      return hidden
        ? `Invisible tag characters that spell ${quote(hidden)}`
        : "Invisible tag character";
    }
    case "padding": {
      const breaks = raw.split("\n").length - 1;
      return `Long blank stretch (${raw.length} characters, ${breaks} line breaks): can push text out of view`;
    }
    default:
      break;
  }
  const name = NAMES[kind] ?? "Unsafe text";
  // Escape sequences are one thing however long; single characters come in runs.
  const isSequence = raw.startsWith("\u001B") || /^[\u0080-\u009F]/.test(raw);
  const characters = isSequence ? 1 : Array.from(raw).length;
  return characters > 1 ? `${name} (${characters} in a row)` : name;
}
