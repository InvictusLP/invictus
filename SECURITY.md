# Security

Report a vulnerability privately, never in a public place:

- From outside INVICTUS: to the contact published by the web app at `/.well-known/security.txt`.
- As a collaborator of this private repository: in an issue labelled `security`, which only collaborators can see.

Include what is affected, how to reproduce it and its impact. A report is acknowledged within 72 hours and handled
through the incident process ([ADR-0076][adr-0076]); a personal-data breach is notified as
[ADR-0079][adr-0079] requires. Do not test against production data or other users' accounts.

[adr-0076]: https://github.com/frzxw/invictus-specs/blob/main/docs/decisions/ADR-0076.md
[adr-0079]: https://github.com/frzxw/invictus-specs/blob/main/docs/decisions/ADR-0079.md
