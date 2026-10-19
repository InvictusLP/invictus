# Security

Report a vulnerability privately, never in a public place:

- From outside INVICTUS: to the contact published by the web app at `/.well-known/security.txt`.
- As a collaborator of this private repository: in an issue labelled `security`, which only collaborators can see.

Include what is affected, how to reproduce it and its impact. A report is acknowledged within 72 hours and handled
through the incident process ([ADR-0076](docs/decisions/ADR-0076.md)); a personal-data breach is notified as
[ADR-0079](docs/decisions/ADR-0079.md) requires. Do not test against production data or other users' accounts.
