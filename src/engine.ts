import type { FindingKind } from "./index.js";
import { SgrFilter } from "./sgr.js";
import {
  allowedAfter,
  BLACK_FLAG,
  canJoinEmoji,
  classify,
  isPictograph,
  isUnusualSpace,
  matchFlagTags,
  ZWJ,
} from "./unicode.js";

export interface EngineOptions {
  keepSgr: boolean;
  showLinks: boolean;
  /** Show what would be removed as <U+XXXX> instead of dropping it. */
  visible: boolean;
  /** Treat every invisible character as suspect, including those in emoji and joining scripts. */
  strict: boolean;
}

/** `raw` is the offending input: one character, or a whole escape sequence. */
export type Report = (kind: FindingKind, index: number, raw: string) => void;

const enum State {
  Ground,
  Escape,
  Csi,
  String,
  /** Inside a string, just after an ESC that may begin its terminator. */
  StringEscape,
}

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const ESC = 0x1b;
const DEL = 0x7f;
const ST = 0x9c;

/** Longest sequences recognised as a unit. Both bound the memory a stream can hold. */
export const MAX_SEQUENCE = 256;
export const MAX_STRING = 65_536;

const STRING_INTRODUCERS: Readonly<Record<number, FindingKind>> = {
  0x50: "dcs",
  0x58: "sos",
  0x5d: "osc",
  0x5e: "pm",
  0x5f: "apc",
};

const TMUX = /^(?:\u001BP|\u0090)tmux;/;

const isControl = (cp: number): boolean => cp < 0x20 || (cp >= DEL && cp <= 0x9f);
const isCancel = (cp: number): boolean => cp === 0x18 || cp === 0x1a;
/** Everything some terminal or viewer treats as the end of a line. */
const isLineBreak = (cp: number): boolean =>
  (cp >= LF && cp <= CR) || cp === 0x85 || cp === 0x2028 || cp === 0x2029;

export function codePointLabel(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * One pass over the input, one character at a time.
 *
 * Stage one recognises escape sequences. A complete sequence is dropped (or
 * shown) as a unit. An incomplete one loses only its control characters, and
 * its printable characters are printed, so nothing after a stray introducer
 * goes missing. No sequence extends past a line break.
 *
 * Stage two decides about single characters. Controls never reach the output;
 * the only ESC that can is one SgrFilter wrote. That is why removal cannot
 * assemble a new sequence.
 */
export class Engine {
  private out = "";
  private position = 0;
  private highSurrogate = "";
  /** Index of a CR whose meaning depends on the next character, or -1. */
  private pendingCr = -1;

  private state = State.Ground;
  private sequence = "";
  private sequenceStart = 0;
  private stringKind: FindingKind = "osc";
  /** Offset in `sequence` of the ESC that led to StringEscape. */
  private escapeOffset = 0;
  /** The open string is a tmux passthrough. Cached so the buffer is not rescanned. */
  private isTmux = false;

  /** Last character printed, or 0 at the start and after a colour change. */
  private previous = 0;
  /** An emoji ZWJ, or flag tags, held until what follows proves them benign. */
  private held: { cp: number; index: number }[] = [];

  private readonly sgr = new SgrFilter();
  private openLink = "";
  private muted = false;

  constructor(
    private readonly options: EngineOptions,
    private readonly report?: Report,
  ) {}

  write(chunk: string): string {
    const text = this.highSurrogate + chunk;
    this.highSurrogate = "";
    let i = 0;
    while (i < text.length) {
      const first = text.charCodeAt(i);
      if (this.state === State.Ground && this.pendingCr < 0 && this.held.length === 0) {
        let end = i;
        let code = first;
        while ((code >= 0x20 && code < DEL) || code === LF || code === TAB) {
          code = text.charCodeAt(++end); // NaN at the end stops the loop
        }
        if (end > i) {
          this.out += text.slice(i, end);
          this.previous = text.charCodeAt(end - 1);
          this.position += end - i;
          i = end;
          continue;
        }
      }
      if (first >= 0xd800 && first <= 0xdbff && i + 1 === text.length) {
        this.highSurrogate = text.slice(i);
        break;
      }
      const cp = text.codePointAt(i) ?? 0;
      const size = cp > 0xffff ? 2 : 1;
      this.step(cp, this.position);
      this.position += size;
      i += size;
    }
    return this.take();
  }

  end(): string {
    if (this.highSurrogate) {
      this.step(this.highSurrogate.charCodeAt(0), this.position);
      this.highSurrogate = "";
    }
    if (this.pendingCr >= 0) this.resolveCr();
    if (this.state !== State.Ground) this.abandon();
    this.closeLink();
    this.release(0);
    if (this.options.keepSgr) this.out += this.sgr.reset();
    return this.take();
  }

  private take(): string {
    const out = this.out;
    this.out = "";
    return out;
  }

  // ---- Stage one: escape sequences -----------------------------------------

  private step(cp: number, index: number): void {
    if (this.pendingCr >= 0) {
      if (cp === LF) {
        this.pendingCr = -1;
        this.print(LF);
        return;
      }
      if (cp === CR) {
        // A run of CRs moves the cursor no further than one does.
        this.note("carriage-return", this.pendingCr, "\r");
        if (this.options.visible) this.show(CR);
        this.pendingCr = index;
        return;
      }
      this.resolveCr();
    }

    switch (this.state) {
      case State.Ground:
        this.ground(cp, index);
        return;
      case State.Escape:
      case State.Csi:
        this.inSequence(cp, index);
        return;
      case State.String:
        this.inString(cp, index);
        return;
      case State.StringEscape:
        this.afterStringEscape(cp, index);
        return;
    }
  }

  private ground(cp: number, index: number): void {
    if (cp === ESC) this.begin(State.Escape, cp, index);
    else if (cp === 0x9b) this.begin(State.Csi, cp, index);
    else if (cp === CR) this.pendingCr = index;
    else {
      const kind = cp >= 0x90 && cp <= 0x9f ? STRING_INTRODUCERS[cp - 0x40] : undefined;
      if (kind) {
        this.stringKind = kind;
        this.begin(State.String, cp, index);
      } else this.character(cp, index);
    }
  }

  private begin(state: State, cp: number, index: number): void {
    this.state = state;
    this.isTmux = false;
    this.sequence = String.fromCharCode(cp);
    this.sequenceStart = index;
  }

  /** After ESC, or inside a CSI. */
  private inSequence(cp: number, index: number): void {
    if (isCancel(cp)) {
      this.sequence += String.fromCharCode(cp);
      this.complete("escape");
      return;
    }
    const ignored = cp === DEL || (cp < 0x20 && cp !== ESC && !isLineBreak(cp));
    if ((!ignored && (cp < 0x20 || cp > 0x7e)) || this.sequence.length >= MAX_SEQUENCE) {
      this.abandon();
      this.ground(cp, index);
      return;
    }
    // Terminals act on or skip a control inside a sequence, then carry on
    // with the sequence: ESC NUL [ 2 J still clears the screen.
    const last = this.sequence.charCodeAt(this.sequence.length - 1);
    this.sequence += String.fromCharCode(cp);
    if (ignored) return;

    if (this.state === State.Csi) {
      if (cp >= 0x40) this.complete("csi");
      return;
    }
    if (cp < 0x30) return; // intermediate byte, as in ESC ( B
    const intermediate = last >= 0x20 && last < 0x30;
    const kind = STRING_INTRODUCERS[cp];
    if (intermediate) this.complete("escape");
    else if (cp === 0x5b) this.state = State.Csi;
    else if (kind) {
      this.stringKind = kind;
      this.state = State.String;
    } else this.complete("escape");
  }

  private inString(cp: number, index: number): void {
    if (cp === 0x07 || cp === ST || isCancel(cp)) {
      this.sequence += String.fromCharCode(cp);
      this.complete(this.stringKind);
    } else if (cp === ESC) {
      this.escapeOffset = this.sequence.length;
      this.sequence += "\u001B";
      this.state = State.StringEscape;
    } else if (
      isLineBreak(cp) ||
      (cp >= 0x80 && cp <= 0x9f) ||
      this.sequence.length >= MAX_STRING
    ) {
      this.abandon();
      this.ground(cp, index);
    } else this.sequence += String.fromCodePoint(cp);
  }

  private afterStringEscape(cp: number, index: number): void {
    if (cp === 0x5c || isCancel(cp)) {
      this.sequence += String.fromCharCode(cp);
      this.complete(this.stringKind);
    } else if (cp === ESC && (this.isTmux ||= TMUX.test(this.sequence))) {
      // tmux passthrough doubles every ESC of the sequence it carries.
      this.sequence += "\u001B";
      this.state = State.String;
    } else if ((cp < 0x20 && cp !== ESC && !isLineBreak(cp)) || cp === DEL) {
      if (this.sequence.length < MAX_STRING) this.sequence += String.fromCharCode(cp);
    } else {
      // Not a terminator: the string was cut short by a new escape.
      const tail = this.sequence.slice(this.escapeOffset);
      const tailStart = this.sequenceStart + this.escapeOffset;
      this.sequence = this.sequence.slice(0, this.escapeOffset);
      this.abandon();
      this.state = State.Escape;
      this.isTmux = false;
      this.sequence = tail;
      this.sequenceStart = tailStart;
      this.inSequence(cp, index);
    }
  }

  /** The buffered sequence is whole: drop it, show it, or act on it. */
  private complete(kind: FindingKind): void {
    const raw = this.sequence;
    this.state = State.Ground;
    this.sequence = "";
    const { visible, keepSgr, showLinks } = this.options;

    if (kind === "csi") {
      const sgr = this.parseSgr(raw);
      if (sgr !== undefined) {
        const { output, conceals, blends } = this.sgr.apply(sgr);
        this.note(
          conceals ? "sgr-conceal" : blends ? "sgr-low-contrast" : "sgr",
          this.sequenceStart,
          raw,
        );
        if (keepSgr) {
          if (output) {
            this.release(0);
            this.out += output;
            this.previous = 0;
          }
          return;
        }
        if (visible) this.replay(raw, this.sequenceStart, true);
        return;
      }
    }
    if (kind === "osc") {
      const uri = linkTarget(raw);
      if (uri !== undefined) {
        kind = "osc-link";
        if (showLinks && !visible) {
          this.closeLink();
          this.openLink = uri;
        }
      } else if (oscNumber(raw) === "52") kind = "osc-clipboard";
    }
    this.note(kind, this.sequenceStart, raw);
    if (visible) this.replay(raw, this.sequenceStart, true);
  }

  private parseSgr(raw: string): string | undefined {
    // In visible mode an embedded control has to be shown, so it is no longer plain SGR.
    const text = this.options.visible ? raw : raw.replace(/(?!^)[\u0000-\u001A\u007F]/g, "");
    return /^(?:\u001B\[|\u009B)([0-9:;]*)m$/.exec(text)?.[1];
  }

  /** The buffered sequence will never complete: keep its printable part. */
  private abandon(): void {
    const raw = this.sequence;
    this.state = State.Ground;
    this.sequence = "";
    this.note("incomplete-escape", this.sequenceStart, raw.slice(0, 1));
    this.replay(raw, this.sequenceStart, false);
  }

  /** Sends a buffered sequence through stage two. Its first character is the introducer. */
  private replay(raw: string, start: number, muted: boolean): void {
    const before = this.muted;
    this.muted = muted || before;
    if (this.options.visible) this.show(raw.charCodeAt(0));
    let index = start + 1;
    for (const ch of raw.slice(1)) {
      this.character(ch.codePointAt(0) ?? 0, index);
      index += ch.length;
    }
    this.muted = before;
  }

  private closeLink(): void {
    if (!this.openLink) return;
    const text = ` (${this.openLink})`;
    this.openLink = "";
    const before = this.muted;
    this.muted = true;
    for (const ch of text) this.character(ch.codePointAt(0) ?? 0, 0);
    this.muted = before;
  }

  // ---- Stage two: single characters ----------------------------------------

  private character(cp: number, index: number): void {
    if (isControl(cp) || isLineBreak(cp)) {
      if (cp === LF || cp === TAB) this.print(cp);
      else if (isLineBreak(cp)) {
        this.reject("line-separator", cp, index);
        if (!this.options.visible) this.print(LF);
      } else this.reject(cp === 0x08 ? "backspace" : "control", cp, index);
      return;
    }
    if (cp >= 0xd800 && cp <= 0xdfff) {
      this.reject("lone-surrogate", cp, index);
      if (!this.options.visible) this.print(0xfffd);
      return;
    }
    const kind = classify(cp);
    if (kind === "") {
      if (this.options.strict && isUnusualSpace(cp)) this.reject("unusual-space", cp, index);
      else this.print(cp);
      return;
    }
    if (!this.options.strict && this.isBenign(cp, index, kind)) return;
    this.reject(kind, cp, index);
  }

  /** Prints or holds an invisible character that ordinary text needs here. */
  private isBenign(cp: number, index: number, kind: string): boolean {
    if (kind === "tag") {
      if (this.previous !== BLACK_FLAG || this.held[0]?.cp === ZWJ) return false;
      const match = matchFlagTags([...this.held.map((item) => item.cp), cp]);
      if (match === "no") return false;
      this.held.push({ cp, index });
      if (match === "complete") {
        this.out += String.fromCodePoint(...this.held.map((item) => item.cp));
        this.previous = cp;
        this.held = [];
      }
      return true;
    }
    if (this.held.length > 0) return false;
    if (cp === ZWJ && canJoinEmoji(this.previous)) {
      this.held.push({ cp, index });
      return true;
    }
    if (!allowedAfter(this.previous, cp)) return false;
    this.print(cp);
    return true;
  }

  private print(cp: number): void {
    this.release(cp);
    this.out += String.fromCodePoint(cp);
    this.previous = cp;
  }

  /** Decides about held characters now that `next` is known. */
  private release(next: number): void {
    if (this.held.length === 0) return;
    const held = this.held;
    this.held = [];
    if (held[0]?.cp === ZWJ && isPictograph(next)) {
      this.out += "\u200D";
      return;
    }
    for (const { cp, index } of held) this.reject(classify(cp) || "zero-width", cp, index);
  }

  private reject(kind: FindingKind, cp: number, index: number): void {
    this.note(kind, index, String.fromCodePoint(cp));
    if (this.options.visible) this.show(cp);
  }

  private show(cp: number): void {
    this.release(0);
    this.out += `<${codePointLabel(cp)}>`;
    this.previous = 0x3e;
  }

  private resolveCr(): void {
    const index = this.pendingCr;
    this.pendingCr = -1;
    this.note("carriage-return", index, "\r");
    if (this.options.visible) this.show(CR);
    else this.print(LF);
  }

  private note(kind: FindingKind, index: number, raw: string): void {
    if (!this.muted) this.report?.(kind, index, raw);
  }
}

/** The body of a control string, without introducer and terminator. */
export function stringBody(raw: string): string {
  const start = /^(?:\u001B[\u0000-\u001A\u007F]*[\]PX^_]|[\u0080-\u009F])/.exec(raw)?.[0] ?? "";
  const end = /(?:\u001B[\u0000-\u0019\u007F]*[\\\u0018\u001A]|[\u0007\u0018\u001A\u009C])$/;
  const tail = raw.slice(-300);
  const trimmed = tail.replace(end, "");
  return raw.slice(start.length, raw.length - (tail.length - trimmed.length));
}

export function oscNumber(raw: string): string {
  return /^\d*/.exec(stringBody(raw).slice(0, 16))?.[0] ?? "";
}

/** The target of an OSC 8 sequence ("" when it closes a link), or undefined for other OSCs. */
export function linkTarget(raw: string): string | undefined {
  const body = stringBody(raw);
  if (!body.startsWith("8;")) return undefined;
  const separator = body.indexOf(";", 2);
  return separator < 0 ? "" : body.slice(separator + 1);
}
