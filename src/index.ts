import { codePointLabel, Engine, type EngineOptions } from "./engine.js";
import { describe } from "./messages.js";

export interface SanitizeOptions {
  /**
   * Colours and text styles. "strip" (default) removes them. "keep" rewrites
   * them so they cannot conceal text, blink, or paint text in its own
   * background colour.
   */
  sgr?: "strip" | "keep";
  /**
   * OSC 8 hyperlinks. "strip" (default) keeps the link text only. "show-url"
   * also prints the real target after the text. Clickable links are never kept.
   * Has no effect with `controls: "visible"`, which shows the whole sequence.
   */
  links?: "strip" | "show-url";
  /**
   * "remove" (default) drops unsafe characters. "visible" shows them as
   * `<U+XXXX>` and leaves the rest of each sequence readable.
   */
  controls?: "remove" | "visible";
}

export type FindingKind =
  | "csi"
  | "sgr"
  | "sgr-conceal"
  | "sgr-low-contrast"
  | "osc"
  | "osc-link"
  | "osc-clipboard"
  | "dcs"
  | "apc"
  | "pm"
  | "sos"
  | "escape"
  | "incomplete-escape"
  | "control"
  | "carriage-return"
  | "backspace"
  | "line-separator"
  | "bidi"
  | "zero-width"
  | "tag"
  | "variation-selector"
  | "lone-surrogate"
  | "unusual-space"
  | "padding";

export interface Finding {
  kind: FindingKind;
  /** Offset in the input, in UTF-16 code units (as used by `slice`). */
  index: number;
  /** Length in the input, in UTF-16 code units. */
  length: number;
  /** The first 64 code points, for example `["U+001B", "U+005B"]`. */
  codepoints: string[];
  /** Plain English, safe to print. */
  message: string;
}

export interface Sanitizer {
  /** Returns the text that is safe to print so far. Some may be held back until more arrives. */
  write(chunk: string): string;
  /** Returns the rest. The sanitizer cannot be used afterwards. */
  end(): string;
}

export interface ApprovalRendering {
  /** The command with everything invisible or unsafe shown as `<U+XXXX>`. */
  text: string;
  findings: Finding[];
  /** True when the command continues on another line. */
  multiline: boolean;
}

/** Makes untrusted text inert. The result can be printed to a terminal. */
export function sanitize(text: string, options: SanitizeOptions = {}): string {
  const engine = new Engine(resolve(options));
  return engine.write(requireString(text)) + engine.end();
}

/** The same as `sanitize`, for text that arrives in pieces. */
export function createSanitizer(options: SanitizeOptions = {}): Sanitizer {
  const engine = new Engine(resolve(options));
  let ended = false;
  return {
    write(chunk: string): string {
      if (ended) throw new Error("termveil: write() after end()");
      return engine.write(requireString(chunk));
    },
    end(): string {
      if (ended) return "";
      ended = true;
      return engine.end();
    },
  };
}

/** Lists everything in `text` that `sanitize` would remove or change. */
export function inspect(text: string): Finding[] {
  return collect(requireString(text), {
    keepSgr: false,
    showLinks: false,
    visible: false,
    strict: false,
  }).findings;
}

/**
 * Prepares a command for a person to approve. Stricter than `sanitize`:
 * nothing is dropped silently, every invisible character is shown even where
 * an emoji or a joining script would normally need it, unusual spaces are
 * shown, and long blank stretches are collapsed to a note.
 */
export function renderForApproval(cmd: string): ApprovalRendering {
  const { text, findings } = collect(requireString(cmd), {
    keepSgr: false,
    showLinks: false,
    visible: true,
    strict: true,
  });
  for (const { 0: raw, index } of cmd.matchAll(BLANKS)) {
    if (isPadding(raw)) findings.push(toFinding("padding", index, raw));
  }
  findings.sort((a, b) => a.index - b.index);

  const compact = text
    .replace(BLANKS, (raw) => {
      if (!isPadding(raw)) return raw;
      const breaks = raw.split("\n").length - 1;
      const note = `<blank: ${raw.length} characters, ${breaks} line breaks>`;
      return breaks > 0 ? `${note}\n` : note;
    })
    .replace(REPEATED_LABEL, (all: string, label: string) => {
      return `${label.slice(0, -1)} x${all.length / label.length}>`;
    });

  let end = cmd.length;
  while (end > 0 && " \t\r\n".includes(cmd.charAt(end - 1))) end--;
  return { text: compact, findings, multiline: /[\r\n]/.test(cmd.slice(0, end)) };
}

const BLANKS = /[ \t\r\n]{4,}/g;
const REPEATED_LABEL = /(<U\+[0-9A-F]{4,6}>)\1{3,}/g;

function isPadding(raw: string): boolean {
  return raw.length >= 40 || raw.split("\n").length > 4;
}

/** Kinds whose neighbours are reported as one finding. */
const MERGED: ReadonlySet<FindingKind> = new Set<FindingKind>([
  "control",
  "backspace",
  "carriage-return",
  "line-separator",
  "bidi",
  "zero-width",
  "tag",
  "variation-selector",
  "lone-surrogate",
  "unusual-space",
]);

function collect(
  input: string,
  options: EngineOptions,
): { text: string; findings: Finding[] } {
  const seen: { kind: FindingKind; index: number; length: number }[] = [];
  const engine = new Engine(options, (kind, index, raw) => {
    seen.push({ kind, index, length: raw.length });
  });
  const text = engine.write(input) + engine.end();

  // A held character is reported after the one that settled it.
  seen.sort((a, b) => a.index - b.index);
  const merged: typeof seen = [];
  for (const item of seen) {
    const last = merged[merged.length - 1];
    if (last?.kind === item.kind && MERGED.has(item.kind) && last.index + last.length === item.index) {
      last.length += item.length;
    } else merged.push(item);
  }
  return {
    text,
    findings: merged.map(({ kind, index, length }) =>
      toFinding(kind, index, input.slice(index, index + length)),
    ),
  };
}

function toFinding(kind: FindingKind, index: number, raw: string): Finding {
  const codepoints = Array.from(raw.slice(0, 128), (ch) => codePointLabel(ch.codePointAt(0) ?? 0));
  return {
    kind,
    index,
    length: raw.length,
    codepoints: codepoints.slice(0, 64),
    message: describe(kind, raw, inert),
  };
}

function inert(text: string): string {
  const engine = new Engine({ keepSgr: false, showLinks: false, visible: true, strict: true });
  return engine.write(text) + engine.end();
}

function resolve(options: SanitizeOptions): EngineOptions {
  return {
    keepSgr: choose("sgr", options.sgr, "strip", "keep"),
    showLinks: choose("links", options.links, "strip", "show-url"),
    visible: choose("controls", options.controls, "remove", "visible"),
    strict: false,
  };
}

/** Rejects misspelt options instead of quietly falling back. */
function choose(name: string, value: unknown, off: string, on: string): boolean {
  if (value === undefined || value === off) return false;
  if (value === on) return true;
  throw new TypeError(`termveil: option "${name}" must be "${off}" or "${on}"`);
}

function requireString(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("termveil: expected a string");
  return value;
}
