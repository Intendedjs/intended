# Security policy

## Supported versions

Intended is pre-1.0. Security fixes go into the latest published minor version only.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through [GitHub's vulnerability reporting](https://github.com/intendedjs/intended/security/advisories/new) for this repository.

Include what you found, how to reproduce it, and the versions of Intended and Node.js involved. You will get a reply within a week. Once a fix is released, we credit you in the advisory unless you prefer otherwise.

## Scope

Intended runs your test code with your permissions; running untrusted test files is not a vulnerability in Intended. In scope, for example:

- the HTML report executing text from test titles, errors or output;
- secrets in test context reaching reports or event streams despite redaction;
- the MCP server reading or running files outside the project it was started in;
- the codemod overwriting or deleting files it did not convert.
