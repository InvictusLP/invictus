# API error budget burn

**Alert:** ApiErrorBudgetBurn: 5xx responses spend the budget 14.4 times faster than allowed, over 1 h and 5 min.

## Check

1. Open the API dashboard: which route and status class carry the errors.
2. Open one failing trace from the error list (the `trace_id` is in the log line and the Sentry event).
3. Check Postgres, both Redis instances and the RPC providers: the trace names the slow or failing dependency.

## Act

- A bad release: roll back the image.
- A saturated dependency: shed load and raise its limit.
- Record the cause in the incident note before closing.
