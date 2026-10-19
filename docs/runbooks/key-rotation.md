# Key rotation

Use when a secret in [the inventory](../security/secrets.md) is 90 days old, may have leaked, or a person who held it
leaves (ADR-0038).

1. Issue the new secret at its provider, scoped as narrowly as the provider allows.
2. Store it in the production GitHub environment; for a leak, treat the incident first
   ([incident-response.md](incident-response.md)).
3. Deploy, so the environment file on the server carries it (ADR-0071).
4. Verify the component that uses it works: its health check, and one call that needs the secret.
5. Revoke the old secret at its provider.
6. Update **Last rotated** in the inventory, by name only.

A leaked secret is revoked at once, even before the new one is deployed, when its blast radius is worse than the
outage.
