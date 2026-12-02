# Traceability: Requirement → Implementation → Test

The spec is [spec.md](../specs/001-emergency-assistance-funding/spec.md), Revision 3. Results are from the last full run, `npm test` on 2026-12-02: **16 files, 186 tests, 186 passed, 0 failed, 0 skipped**. See [submission.md](submission.md) for the raw output.

Abbreviations:

- `req.ts` = `src/services/requests.ts`
- `qry.ts` = `src/services/queries.ts`
- `IT/` = `tests/integration/`
- `UT/` = `tests/unit/`
- `E2E` = `tests/e2e/stdio.test.ts`

## Functional requirements

| ID | Requirement (short) | Implementation | Tests | Result |
|---|---|---|---|---|
| FR-001 | Case workers submit requests | `req.ts` `submit`; `src/mcp/tools.ts` `submit_request` | `IT/workflow` AS-1.1; E2E full flow | pass |
| FR-002 | Participant and fund must exist in the caller's nonprofit | `req.ts` `submit` (scoped `EXISTS`); FKs in `001_init.sql` | `IT/validation` AS-5.4; `IT/tenancy` AS-5.16; `IT/schema-guards` | pass |
| FR-003 | Purpose enum; description 1–500 characters after trimming | `src/mcp/schemas.ts` `purposeSchema`, `descriptionSchema`; CHECKs | `IT/validation` AS-5.3; `UT/schemas` | pass |
| FR-004 | New requests are Pending, with submitter, time and ID | `001_init.sql` defaults; `req.ts` `submit` | `IT/workflow` AS-1.1 | pass |
| FR-005 | Submission reserves nothing | `req.ts` `submit` (no fund write) | `IT/workflow` AS-1.1; `IT/funding` AS-2.4 | pass |
| FR-006 | No edits after submission | No edit tool; `002_triggers.sql` `assistance_requests_immutable` | `IT/schema-guards` (immutability trigger) | pass |
| FR-010 | Exactly one of four states | `status` CHECK; state-consistency CHECKs | `IT/schema-guards` | pass |
| FR-011 | Only Pending→Approved, Pending→Rejected and Approved→Paid | `req.ts` `approve`, `reject`, `pay` (guarded `UPDATE … WHERE status=…`) | `IT/reject` AS-3.2, AS-3.3; `IT/retries` AS-4.6 | pass |
| FR-012 | Outcome table for every action and state | `req.ts` status branches under lock | `IT/workflow`, `IT/retries`, `IT/reject` (every cell of the table) | pass |
| FR-013 | Actor and time recorded; reason required; note optional | `req.ts`; `reasonSchema`, `noteSchema`; CHECKs | `IT/reject` AS-3.1, AS-3.4; `IT/workflow` AS-1.4 | pass |
| FR-014 | One history entry per applied change, same transaction; never changed | `req.ts` `insertEvent`; `002_triggers.sql` `request_events_append_only` | `IT/reads` AS-6.4; `IT/workflow` AS-1.4; `IT/schema-guards` | pass |
| FR-020 | available = allocation − committed − paid | `src/domain/money.ts` `balanceFromCents`; `qry.ts` | `UT/money`; `IT/reads` AS-6.3; `reconcile()` after every IT test | pass |
| FR-021 | Approval reserves the full amount only if available | `req.ts` `approve` (conditional `UPDATE`) | `IT/workflow` AS-1.2; `IT/funding` AS-2.2 to AS-2.4 | pass |
| FR-022 | Check and reserve as one indivisible step; no overspend | Fund `FOR UPDATE`, then request; conditional `UPDATE`; `funds_no_overspend` CHECK | `IT/concurrency` AS-2.1 (blocker plus `pg_blocking_pids`), SC-002 stress; negative control in `docs/ai-workflow.md` | pass |
| FR-023 | Payment moves committed to paid once; available unchanged | `req.ts` `pay` | `IT/workflow` AS-1.3; `IT/retries` AS-4.2 | pass |
| FR-024 | Rejection changes no funds | `req.ts` `reject` (request lock only) | `IT/reject` AS-3.1 | pass |
| FR-025 | Exact cents; fractional cents rejected | `amountCentsSchema` (integer); `money.ts` (BigInt formatting); bigint columns plus `toSafeCents` | `UT/money`; `IT/validation` AS-5.1 | pass |
| FR-026 | $0.01 to $1,000,000.00 | `amountCentsSchema`; `amount_cents` CHECK | `IT/validation` AS-5.1, AS-5.2 and boundaries; `IT/schema-guards` | pass |
| FR-027 | Committed and paid equal the request sums; 0 ≤ available ≤ allocation | Stored totals updated under lock; CHECKs | `tests/helpers/db.ts` `reconcile()`, run in `afterEach` of every IT file | pass |
| FR-028 | At most one payment per request, with reference and recorder | `payments_request_uq`; `payments_amount_fk`; `req.ts` `pay` | `IT/schema-guards`; `IT/concurrency` AS-4.3; `IT/retries` AS-4.2 | pass |
| FR-030 | Identity from server configuration; resolved on every call | `src/config.ts` `EAF_STAFF_ID`; `src/auth/identity.ts` `resolveCaller` | `IT/auth`; E2E | pass |
| FR-031 | Missing or unknown identity → UNAUTHENTICATED, reads included | `resolveCaller`; `src/mcp/dispatch.ts` | `IT/auth` AS-5.7, AS-5.8 (every tool); E2E (no or unknown `EAF_STAFF_ID`) | pass |
| FR-032 | Role matrix | `src/auth/permissions.ts` `TOOL_ROLES`, `assertAllowed` | `UT/permissions` (27 cells); `IT/auth` AS-5.9 to AS-5.11; E2E FORBIDDEN | pass |
| FR-033 | Arguments and text grant nothing; unknown fields rejected | `z.strictObject` inputs; no identity fields | `IT/validation` AS-5.5; `IT/auth` AS-5.12, AS-5.13; `UT/schemas`; `UT/envelope` | pass |
| FR-034 | Nonprofit scoping; foreign IDs look the same as missing ones | Every query has `nonprofit_id = $caller`; composite tenant FKs | `IT/tenancy` AS-5.14 to AS-5.17 (identical envelopes, leak scan); `IT/schema-guards`; negative control (below) | pass |
| FR-035 | Check order: identity → role → validation → lookup → state → funds | `src/mcp/dispatch.ts`; handlers | `UT/envelope`; `IT/auth` AS-5.12 | pass |
| FR-040 | Failures change nothing | `withTransaction` rollback; checks before `BEGIN` | `snapshot()` before and after in every negative IT test | pass |
| FR-041 | Repeats are already_applied with no effect; different text ignored (Rev. 3) | `req.ts` status branches under lock | `IT/retries` AS-4.1, AS-4.2, AS-4.4 and the note test; `IT/reject` AS-4.5 | pass |
| FR-042 | Optional idempotency key per (nonprofit, staff) | `ux_request_idem`; `req.ts` `ON CONFLICT DO NOTHING` plus `replayOrConflict` | `IT/idempotency` AS-4.7 to AS-4.9, scoping, unused-key, 5-way forced race | pass |
| FR-043 | Concurrent duplicates → one effect | Locks, guarded updates, unique constraints | `IT/concurrency` AS-4.3; `IT/idempotency` race; `IT/reject` approve-vs-reject race | pass |
| FR-044 | Outcome or error code, readable message, field names | `src/mcp/dispatch.ts` envelope and `toFieldIssues` | `UT/envelope`; all IT error assertions | pass |
| FR-050 | List participants and funds | `qry.ts` `listParticipants`, `listFunds` | `IT/reads` AS-6.1 and participants test | pass |
| FR-051 | Get a request with decision, payment and history | `qry.ts` `getRequest` | `IT/workflow` AS-1.4; `IT/reads` AS-6.4 | pass |
| FR-052 | List requests with filters, newest first | `qry.ts` `listRequests` | `IT/reads` AS-6.2 and the filter tests | pass |
| FR-053 | Funding summaries | `qry.ts` `getFundingSummary` (totals summed as bigint in SQL) | `IT/workflow`; `IT/reads` AS-6.3; `IT/tenancy` AS-5.17 | pass |
| FR-060 | Discoverable MCP tools over stdio | `src/mcp/server.ts` (low-level `Server`); `src/index.ts` | E2E discovery (exactly 9 tools, input and output schemas) | pass |
| FR-061 | Data persists across restarts | PostgreSQL with a named Docker volume | E2E (three server processes share one database); demo | pass |
| FR-062 | Separate setup and reset command | `scripts/reset.ts` (`npm run db:reset`) | Used by every IT and E2E test; quickstart run | pass |
| FR-063 | Logs separate from protocol output | `src/log.ts` (stderr only) | E2E: no transport parse errors, logs present on stderr; `grep` shows no stdout writes in `src/` | pass |
| FR-064 | No leaks of another nonprofit's data in results or logs | Generic `INTERNAL_ERROR`; logs hold no free text | `UT/envelope` (INTERNAL_ERROR without details); `IT/tenancy` leak scan | pass |

## Success criteria

| ID | Evidence | Result |
|---|---|---|
| SC-001 | Every AS-1.1 to AS-6.4 is an automated test (table below) | pass |
| SC-002 | `IT/concurrency` "SC-002 twenty simultaneous …": exactly 16 approved and 4 refused against $500 | pass (also with `--repeats 4`) |
| SC-003 | `IT/retries`, `IT/concurrency` AS-4.3: one payment row per Paid request | pass |
| SC-004 | `IT/tenancy` (identical NOT_FOUND envelopes, leak scan); `IT/schema-guards` (cross-tenant FKs) | pass |
| SC-005 | `reconcile()` in `afterEach` of every integration test | pass |
| SC-006 | `snapshot()` equality around every refused action | pass |
| SC-007 | `npm run demo` (4 business actions plus reads, no LLM); E2E full flow | pass |
| SC-008 | `get_funding_summary` with `fundId` returns one fund's balances in one call | pass |

## Acceptance scenarios

| Scenario | Test |
|---|---|
| AS-1.1 to AS-1.4 | `IT/workflow.test.ts` (and E2E full flow) |
| AS-2.1 | `IT/concurrency.test.ts` (concurrent) and `IT/funding.test.ts` (sequential) |
| AS-2.2 to AS-2.4 | `IT/funding.test.ts` |
| AS-3.1 to AS-3.4 | `IT/reject.test.ts` |
| AS-4.1, 4.2, 4.4, 4.6 | `IT/retries.test.ts` |
| AS-4.3 | `IT/concurrency.test.ts` |
| AS-4.5 | `IT/reject.test.ts` |
| AS-4.7 to AS-4.9 | `IT/idempotency.test.ts` |
| AS-5.1 to AS-5.6 | `IT/validation.test.ts` |
| AS-5.7 to AS-5.13 | `IT/auth.test.ts` (5.7, 5.8 and 5.9 also in E2E) |
| AS-5.14 to AS-5.17 | `IT/tenancy.test.ts` |
| AS-6.1 to AS-6.4 | `IT/reads.test.ts` |

## Negative controls

These are mutations made by hand that the tests must catch. Each was reverted, and `diff` confirmed the restored file was identical.

| Mutation | Tests that failed | Where recorded |
|---|---|---|
| Removed `FOR UPDATE` on the fund and the conditional availability check in `approve` | `IT/concurrency` AS-2.1 (`INTERNAL_ERROR` from the CHECK constraint instead of `INSUFFICIENT_FUNDS`) | `docs/ai-workflow.md`, example 3 |
| Removed `r.nonprofit_id = $1` from `REQUEST_SELECT` in `qry.ts` | `IT/tenancy` (2 tests: NP-B could read NP-A's request) | `docs/ai-workflow.md`, example 2 |
