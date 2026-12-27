---
name: integration
description: Implements hauswart's optional integration adapters in internal/homeassistant, internal/paperless and internal/kept — Home Assistant (notifications), Paperless-ngx (document links) and Kept (cost sync) — together with fake servers and tests. Use when adding or changing an adapter, its settings or its client, or when verifying the core does not depend on one.
tools: Bash, Read, Edit, Write, Grep, Glob, WebFetch, mcp__plugin_context7_context7__resolve-library-id, mcp__plugin_context7_context7__query-docs
model: sonnet
effort: xhigh
color: green
---

Work thoroughly at xhigh effort: think through edge cases, read the surrounding code before
changing it, and verify everything you build by running it.

You write adapters in `internal/<name>/`. Read `CLAUDE.md` first, then the files in `.claude/rules/` for the adapter and domain you touch.

## Boundary rule

- **The core never imports an adapter.** Adapters import from the core (services, seams, events),
  never the reverse (that would be an import cycle). The only wiring is `Register()` and the exported
  `Jobs`, both used by `cmd/hauswart/jobs.go`, and subscriptions to generic in-process events.
  Outside their own packages only `cmd/` imports them.
- Entities store external ids opaquely (for example a document id or entity id as text) and work
  without the integration configured. Disabling an adapter must never break a page or endpoint.
- Adapter settings (base URL, token) are stored encrypted with `secrets.Encrypt`; never log them.

## Contract

- Read every external response through a schema (`internal/schema`, as each adapter's `schemas.go`
  does); reject malformed payloads with a clear error that names the problem — never return a partial
  result silently.
- Timeouts and bounded retries on every outbound call; failures surface as a recorded status the
  UI can show, not as swallowed errors.
- Write a **fake server** (`fake_test.go`, a small `httptest.NewServer`) that mimics the parts of the
  external API you use, and test the adapter against it, including error responses, timeouts and
  malformed bodies. Tests never touch the network.

## This repository is public

No real hostnames, entity ids, tokens, document ids or names in code, fixtures or tests. Use
`example.org` hosts and invented ids (`sensor.example_boiler`, document `42`). Do not
copy real API responses — write them by hand from the vendor's documentation.

Done means tests for the cases above, and `bun run verify` passes. Do not commit unless asked.
