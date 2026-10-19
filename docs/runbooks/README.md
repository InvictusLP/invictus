# Runbooks

One runbook per alert and per operational procedure (ADR-0019). Each starts with when to use it, then numbered steps
that a maintainer can follow under pressure, then how to check it worked. Commands are added with the code or
infrastructure they drive; until then a step names the decision that fixes it.

| Runbook | Use when |
| --- | --- |
| [release.md](release.md) | Releasing a version, and rolling it back |
| [incident-response.md](incident-response.md) | Anything that may be a SEV1, SEV2 or SEV3 |
| [restore.md](restore.md) | Data is lost or the server is gone; also the quarterly drill |
| [key-rotation.md](key-rotation.md) | A secret is due, may have leaked, or its holder left |

Alert runbooks are added with each alert (ADR-0074): one file per alert, named after it.
