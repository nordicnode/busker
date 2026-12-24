# Transparency: /usage and Open Books (ADR-0007)

Radical transparency is a hard rule: users can always see why their
budget is what it is. Nothing here is faked — until revenue exists,
every figure honestly reads $0.

## `/usage` (CLI, spec; backend stub live)

Shows, per user:

- today's daily paid pool (total, all Free users),
- your share of today's pool,
- yesterday's confirmed revenue,
- the model and provider serving you,
- the real cost of your last request.

Backend today: `GET /v1/usage` and `GET /v1/config` expose the public
figures (`daily_paid_pool_usd_micros`, `yesterday_revenue_usd_micros`,
`paid_providers`) read from KV key `daily-paid-pool`. Per-user fields
(`your_share_usd_micros`, `model`, `provider`,
`last_request_cost_usd_micros`) return `null` until auth and the proxy
exist; they must never be invented. When the pool is empty, the CLI
explains why and offers the free promo models or BYOK — never a bare
hard stop.

Backend today: `GET /v1/transparency` serves the public aggregates
(yesterday's recognised revenue by source, inference spend by route,
infra, net, today's pool, providers); unreadable figures are `null`.

## Open Books (public page, spec; not built)

Static page in `site/`, regenerated daily from the dashboard/ledger:

- revenue by source (sponsors, ads, Plus, affiliates),
- inference spend by provider,
- infra cost,
- net (must never be negative beyond the $10/month out-of-pocket cap),
- current sponsors and what each paid,
- model providers in use,
- every cap/pool change with its reason.

**Estimated spend is its own line (format v2, 2026-12-23).** When a
paid request's real cost is unknown after dispatch, or the provider
reported more than the reservation, Busker charges the full
reservation as a worst case (ADR-0009). Open Books publishes that as
a separate *estimated* paid-inference line next to the
*provider-reported* line. The paid-inference total is unchanged and
still includes the estimates (the conservative direction). Daily
record `schema_version` 2 (`paid_inference_reported_micros` /
`paid_inference_estimated_micros`), ledger CSV kind
`pool_spend_estimated`, snapshot field `pool_spend_estimated_cents`.
Version 1 records, CSVs and snapshots still read; their split shows
as unknown, never as $0.

Source data: `revenue_ledger`, `credits`, `usage_ledger`,
`daily_rollup` (migrations 0001/0002). The page publishes aggregates
only — never user prompts, code, or per-user data.
