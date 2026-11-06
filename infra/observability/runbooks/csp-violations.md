# CSP violations

**Alert:** CspViolations: more than 20 reports of one directive in 10 minutes, for 10 minutes.

Reports are sent by browsers and can be forged by anyone who can reach the endpoint, and a flood can use up the
endpoint's per-minute budget. A count alone proves nothing: confirm a suspected violation with an independent signal (a
matching page in the web logs, a dependency change, a user report) before treating it as an injection.

## Check

1. Search the API log for `security.csp_violation`: each line has the directive, the blocked origin and the page path
   (never a query).
2. One blocked origin on every page: a script or frame was added, by us or by something injected.
3. One page only: a change of that page.
4. Did a deploy or a third-party change (Privy, Turnstile) come first.

## Act

- Our change: add the origin to `apps/web/scripts/shells.mjs` in a pull request, or remove the call.
- An origin nobody added: treat it as an injection: find where it enters (a dependency, a stored value shown as HTML),
  rotate anything the page could read, and do not widen the policy to silence it.
- Noise from a browser extension (an origin on many pages from a few users, `inline` or `eval` from extensions): raise
  the alert's threshold here with the figure you measured.
