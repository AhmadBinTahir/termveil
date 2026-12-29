# Security policy

## Reporting a vulnerability

Please report privately through the repository's **Security** tab, under **Report a vulnerability**. Do not open a public issue for a bypass.

Include the input as an escaped string (for example `"\u001b[2J"`), the options used, and what the terminal did, with its name and version.

## What counts

A vulnerability is any input for which the output of `sanitize`, `createSanitizer`, `renderForApproval`, or a finding's `message`:

- makes a terminal do anything other than print text, move to the next line or tab stop, or, with `sgr: "keep"`, change style;
- contains a bidirectional control, or an invisible character outside the ordinary spellings listed in the README;
- with `sgr: "keep"`, conceals text or paints it in an explicitly set background of nearly the same colour;
- differs between `sanitize` and `createSanitizer`, or changes when sanitized again;
- takes more than linear time, or makes a stream hold more than about 64K characters.

The items under "Limits" in the README are known and are not vulnerabilities, though ideas for improving them are welcome as issues.

## Supported versions

Fixes go into the latest release.
