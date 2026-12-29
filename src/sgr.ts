/** Colours are a palette index (0-255), TRUE_COLOUR | 0xRRGGBB, or DEFAULT. */
const TRUE_COLOUR = 0x1000000;
const DEFAULT = -1;

interface Style {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strike: boolean;
  fg: number;
  bg: number;
}

const PLAIN: Readonly<Style> = {
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
  strike: false,
  fg: DEFAULT,
  bg: DEFAULT,
};

/** xterm's default values for the 16 themeable colours. */
const BASE_16: readonly number[] = [
  0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5, 0x7f7f7f,
  0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
];

/** Text whose contrast with its own background is below this is treated as hidden. */
const MIN_CONTRAST = 1.5;
/** Fixed black and white: entries of the 6x6x6 cube, which themes leave alone. */
const CUBE_BLACK = 16;
const CUBE_WHITE = 231;

function toRgb(colour: number): number {
  if (colour >= TRUE_COLOUR) return colour - TRUE_COLOUR;
  if (colour < 16) return BASE_16[colour] ?? 0;
  if (colour >= 232) return (8 + (colour - 232) * 10) * 0x010101;
  const level = (n: number): number => (n === 0 ? 0 : 55 + n * 40);
  const i = colour - 16;
  return (
    level(Math.floor(i / 36)) * 0x10000 + level(Math.floor(i / 6) % 6) * 0x100 + level(i % 6)
  );
}

const channels = (rgb: number): number[] => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];

function luminance(rgb: number): number {
  const [r = 0, g = 0, b = 0] = channels(rgb).map((value) => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number, b: number): number {
  const la = luminance(toRgb(a));
  const lb = luminance(toRgb(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blendsIn(style: Style): boolean {
  if (style.fg === DEFAULT || style.bg === DEFAULT) return false;
  if (contrast(style.fg, style.bg) < MIN_CONTRAST) return true;
  // Many terminals draw bold text in the bright variant of colours 0-7.
  return style.bold && style.fg < 8 && contrast(style.fg + 8, style.bg) < MIN_CONTRAST;
}

/** The nearest style that cannot hide text, as far as that is knowable. */
function readable(wanted: Style): Style {
  const style = { ...wanted };
  if (style.bg !== DEFAULT) {
    style.dim = false;
    // The theme's default foreground is unknown, so do not rely on it here.
    if (style.fg === DEFAULT || blendsIn(style)) {
      style.fg =
        contrast(CUBE_BLACK, style.bg) >= contrast(CUBE_WHITE, style.bg) ? CUBE_BLACK : CUBE_WHITE;
    }
  } else if (style.fg !== DEFAULT) {
    // Near-black or near-white text is what vanishes on a dark or light theme.
    const rgb = channels(toRgb(style.fg));
    if (rgb.every((value) => value <= 64) || rgb.every((value) => value >= 191)) {
      style.fg = DEFAULT;
    }
  }
  return style;
}

function encode(style: Style): string {
  const codes = ["0"];
  if (style.bold) codes.push("1");
  if (style.dim) codes.push("2");
  if (style.italic) codes.push("3");
  if (style.underline) codes.push("4");
  if (style.inverse) codes.push("7");
  if (style.strike) codes.push("9");
  const colour = (value: number, base: number): void => {
    if (value === DEFAULT) return;
    if (value >= TRUE_COLOUR) codes.push(`${base + 8};2;${channels(value).join(";")}`);
    else if (value < 8) codes.push(String(base + value));
    else if (value < 16) codes.push(String(base + 52 + value));
    else codes.push(`${base + 8};5;${value}`);
  };
  colour(style.fg, 30);
  colour(style.bg, 40);
  return codes.length === 1 ? "\u001B[0m" : `\u001B[${codes.join(";")}m`;
}

/** Parses the arguments of 38, 48 or 58. `used` counts the semicolon fields consumed. */
function extendedColour(
  fields: readonly string[],
  at: number,
): { colour: number | undefined; used: number } {
  const sub = (fields[at] ?? "").split(":");
  const colonForm = sub.length > 1;
  const args = colonForm ? sub.slice(1) : fields.slice(at + 1, at + 5);
  const byte = (text: string | undefined): number | undefined => {
    const value = text === "" ? 0 : Number(text);
    return Number.isInteger(value) && value <= 255 ? value : undefined;
  };
  if (args[0] === "5") return { colour: byte(args[1]), used: colonForm ? 0 : 2 };
  if (args[0] === "2") {
    // The colon form may carry a colour-space id before the three channels.
    const rgb = (colonForm && args.length > 4 ? args.slice(2, 5) : args.slice(1, 4)).map(byte);
    const [r, g, b] = rgb;
    const known = r !== undefined && g !== undefined && b !== undefined;
    return {
      colour: known ? TRUE_COLOUR + r * 0x10000 + g * 0x100 + b : undefined,
      used: colonForm ? 0 : 4,
    };
  }
  // Unknown form: where its arguments end is unknown, so ignore the rest.
  return { colour: undefined, used: colonForm ? 0 : fields.length };
}

/**
 * Tracks the colour state that untrusted text asks for and re-encodes a safe
 * version of it. Nothing from the input is copied through: every sequence that
 * leaves here was written by encode().
 */
export class SgrFilter {
  private wanted: Style = { ...PLAIN };
  private shown = encode(PLAIN);

  /** Applies one parameter string. Returns the sequence to print, or "". */
  apply(params: string): { output: string; conceals: boolean; blends: boolean } {
    const conceals = this.update(params);
    const next = encode(readable(this.wanted));
    const output = next === this.shown ? "" : next;
    this.shown = next;
    return { output, conceals, blends: blendsIn(this.wanted) };
  }

  /** The sequence that returns to plain text, or "" when already plain. */
  reset(): string {
    return this.apply("").output;
  }

  private update(params: string): boolean {
    const fields = params.split(";");
    let conceals = false;
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i] ?? "";
      const code = Number(field.split(":")[0]);
      const style = this.wanted;
      if (code === 0) this.wanted = { ...PLAIN };
      else if (code === 1) style.bold = true;
      else if (code === 2) style.dim = true;
      else if (code === 3) style.italic = true;
      else if (code === 4) style.underline = field !== "4:0";
      else if (code === 7) style.inverse = true;
      else if (code === 8) conceals = true;
      else if (code === 9) style.strike = true;
      else if (code === 21) style.underline = true;
      else if (code === 22) style.bold = style.dim = false;
      else if (code === 23) style.italic = false;
      else if (code === 24) style.underline = false;
      else if (code === 27) style.inverse = false;
      else if (code === 29) style.strike = false;
      else if (code >= 30 && code <= 37) style.fg = code - 30;
      else if (code === 39) style.fg = DEFAULT;
      else if (code >= 40 && code <= 47) style.bg = code - 40;
      else if (code === 49) style.bg = DEFAULT;
      else if (code >= 90 && code <= 97) style.fg = code - 82;
      else if (code >= 100 && code <= 107) style.bg = code - 92;
      else if (code === 38 || code === 48 || code === 58) {
        const { colour, used } = extendedColour(fields, i);
        i += used;
        if (colour !== undefined && code === 38) style.fg = colour;
        if (colour !== undefined && code === 48) style.bg = colour;
      }
    }
    return conceals;
  }
}
