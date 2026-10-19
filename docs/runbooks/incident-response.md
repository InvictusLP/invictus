# Incident response

Use when an alert fires, a user reports a failure, or a security report arrives (ADR-0076).

## Classify

| Severity | When | Acknowledge |
| --- | --- | --- |
| SEV1 | Funds or user data at risk, or the product down | Within 15 minutes, by the maintainer on call |
| SEV2 | A major feature down or degraded | No target set yet |
| SEV3 | Minor | Next weekly triage (ADR-0156) |

When unsure, take the higher severity.

## Respond

1. Open an issue labelled with the severity, `bug` or `security`, and the area; it is the incident's record.
2. Contain first. Funds at risk: switch the affected (chain, protocol, action) off, the reverse of its switch-on in
   ADR-0118, so it shows disabled with its reason. A bad release: [roll back](release.md#rollback). A leaked secret:
   [rotate it](key-rotation.md). A provider failing: let the transport's tiers carry it, or remove the endpoint.
3. Tell users through the status message in the app and on Telegram; say what is affected, not the cause.
4. Keep a timeline in the issue: each finding and action with its time.
5. Personal data affected: start the breach notice now, in writing to the affected users and the Indonesian authority
   within 3×24 hours, and to the EU supervisory authority within 72 hours (ADR-0079).

## After

1. Close the incident when the cause is removed and the SLOs recover.
2. SEV1 and SEV2: a blameless postmortem within five days, from
   [the template](../templates/postmortem.md), with each action as an issue.
3. A rule that would have prevented it goes into `CLAUDE.md` under Lessons learned, with its source (ADR-0157).
