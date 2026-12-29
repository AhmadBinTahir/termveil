/** What an invisible or layout-changing character is, or "" for ordinary text. */
export type InvisibleClass = "" | "bidi" | "zero-width" | "tag" | "variation-selector";

export const ZWNJ = 0x200c;
export const ZWJ = 0x200d;
export const BLACK_FLAG = 0x1f3f4;

/**
 * Covers every Default_Ignorable_Code_Point plus the remaining invisible Cf
 * characters. Written as fixed ranges, not \p{...}, so the answer does not
 * change with the Unicode version of the host. test/benign.test.mjs compares
 * it with the host's own tables.
 */
export function classify(cp: number): InvisibleClass {
  if (cp < 0xad) return "";
  if (
    cp === 0x061c ||
    cp === 0x200e ||
    cp === 0x200f ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069)
  ) {
    return "bidi";
  }
  if (
    (cp >= 0x180b && cp <= 0x180d) ||
    cp === 0x180f ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return "variation-selector";
  }
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag";
  if (
    cp === 0xad || // soft hyphen
    cp === 0x034f || // combining grapheme joiner
    cp === 0x115f || // Hangul fillers
    cp === 0x1160 ||
    cp === 0x3164 ||
    cp === 0xffa0 ||
    cp === 0x17b4 || // Khmer inherent vowels
    cp === 0x17b5 ||
    cp === 0x180e || // Mongolian vowel separator
    (cp >= 0x200b && cp <= 0x200d) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0xfeff ||
    (cp >= 0xfff0 && cp <= 0xfffb) ||
    (cp >= 0x1bca0 && cp <= 0x1bca3) || // shorthand format controls
    (cp >= 0x1d173 && cp <= 0x1d17a) || // musical format controls
    (cp >= 0xe0080 && cp <= 0xe0fff)
  ) {
    return "zero-width";
  }
  return "";
}

/** Blank characters that are easily mistaken for an ASCII space, or for nothing. */
export function isUnusualSpace(cp: number): boolean {
  return (
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x2800 ||
    cp === 0x3000
  );
}

const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
const JOINS_EMOJI = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]$/u;
const EMOJI = /^\p{Emoji}$/u;
const IDEOGRAPH = /^\p{Ideographic}$/u;
const STANDARD_VARIANT_BASE = /^[\p{Sm}\p{So}\p{Script=Myanmar}\p{Script=Phags_Pa}\p{Ideographic}]$/u;
const MONGOLIAN = /^\p{Script=Mongolian}$/u;
/** Letters and marks of the scripts whose spelling uses ZWJ and ZWNJ. */
const JOINING_SCRIPT =
  /^(?=[\p{L}\p{M}])[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mandaic}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Phags_Pa}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\u064B-\u0655\u0670]$/u;

const char = (cp: number): string => String.fromCodePoint(cp);

export function isPictograph(cp: number): boolean {
  return cp > 0x7f && PICTOGRAPH.test(char(cp));
}

export function canJoinEmoji(cp: number): boolean {
  return cp > 0x7f && JOINS_EMOJI.test(char(cp));
}

/** Is invisible character `cp` ordinary spelling directly after `prev`? */
export function allowedAfter(prev: number, cp: number): boolean {
  if (prev === 0) return false;
  const base = char(prev);
  if (cp === ZWNJ || cp === ZWJ) return JOINING_SCRIPT.test(base);
  if (cp === 0xfe0e || cp === 0xfe0f) return EMOJI.test(base);
  if (cp >= 0xfe00 && cp <= 0xfe0d) {
    return prev > 0x7f && STANDARD_VARIANT_BASE.test(base);
  }
  if (cp >= 0xe0100 && cp <= 0xe01ef) return IDEOGRAPH.test(base);
  if (cp >= 0x180b && cp <= 0x180f) return MONGOLIAN.test(base) && classify(prev) === "";
  return false;
}

/** The tag spellings of the three flags recommended for interchange: England, Scotland, Wales. */
const FLAG_TAGS: readonly (readonly number[])[] = ["gbeng", "gbsct", "gbwls"].map((region) => [
  ...Array.from(region, (letter) => 0xe0000 + letter.charCodeAt(0)),
  0xe007f,
]);

/** Matches the tag characters seen after a black flag against the known flags. */
export function matchFlagTags(tags: readonly number[]): "no" | "partial" | "complete" {
  for (const flag of FLAG_TAGS) {
    if (tags.every((tag, i) => tag === flag[i])) {
      return tags.length === flag.length ? "complete" : "partial";
    }
  }
  return "no";
}
