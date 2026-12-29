# Contributing

You need Node 20 or later.

```sh
npm ci
npm run check   # type check, build, test
```

The tests run against `dist/`, so build before `npm test`.

## Rules

- **No runtime dependencies**, and nothing from Node in `src/index.ts` or what it imports. Only `src/cli.ts` may use Node.
- **Escapes only.** Write `\u202E`, never the character itself. A test scans every file.
- **Test the effect.** `test/terminal.mjs` is a small terminal that records what text would do. It must stay independent of `src/`: do not import from there or copy its tables. If you find a bypass that it does not notice, teach it first and then fix the code.
- **Every removal needs a benign counterpart.** If you make a rule stricter, add ordinary text near the rule to `test/benign.test.mjs`.

## Fuzzing

```sh
TERMVEIL_SEED=7 TERMVEIL_CASES=20000 npm test
```

A failure prints its seed, case number and input.

## Where things are

| File | Contents |
| --- | --- |
| `src/index.ts` | Public API |
| `src/engine.ts` | Escape sequence recognition and per-character decisions |
| `src/unicode.ts` | Invisible characters and where they are ordinary |
| `src/sgr.ts` | Colour rewriting for `sgr: "keep"` |
| `src/messages.ts` | Wording of findings |
| `src/cli.ts` | Command line |
