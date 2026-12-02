# Submission Notes

Feature: [Emergency Assistance Funding](../specs/001-emergency-assistance-funding/spec.md) (spec Revision 3).

## Actual time spent

| Phase                                 | Time   |
| ------------------------------------- | ------ |
| Specification, clarification and plan | 50mins |
| Implementation and tests              | 40mins |
| Documentation and verification        | 30mins |
| **Total**                             | _3hr_  |

## Deliverables

| Item | Location |
|---|---|
| Initial specification and revisions | `specs/001-emergency-assistance-funding/spec.md`: Revision History rows 1 (initial), 2 (clarifications) and 3 (FR-041 addendum) |
| Plan, research, data model, contracts, quickstart | `specs/001-emergency-assistance-funding/` (`plan.md` revision log entries 1–3) |
| Task list with completion state | `specs/001-emergency-assistance-funding/tasks.md` (65 of 65 marked done) |
| Server | `src/` (stdio entry `src/index.ts`, built to `dist/index.js`) |
| Migrations, seed and reset | `migrations/`, `scripts/reset.ts`, `scripts/seed-data.ts` (`npm run db:reset`) |
| Tests | `tests/unit`, `tests/integration`, `tests/e2e` |
| MCP client demo and configuration | `scripts/demo.ts` (`npm run demo`); client configuration in `README.md` |
| Requirement → code → test map | `docs/traceability.md` |
| AI workflow evidence | `docs/ai-workflow.md` (3 examples) |

## Clean-checkout run of the quickstart (tasks.md T063)

The repository was copied without `node_modules`, `dist`, `.env` or a database volume. Every quickstart command was then run in order. The main database container was stopped during the run, because both use port 5433, and restarted afterwards. Excerpted output:

```text
### node v22.23.3 npm 10.9.9
$ npm ci
found 0 vulnerabilities
$ cp .env.example .env
$ docker compose up -d --wait db
 Container eaf-clean-db-1  Healthy
$ npm run db:migrate
applied migrations: 001_init.sql, 002_triggers.sql
$ npm run db:reset
reset complete: 2 nonprofits, 6 staff, 5 participants, 3 funds
$ npm run build
build ok
$ npm run typecheck
typecheck ok
$ EAF_STAFF_ID=stf_a_cw node dist/index.js </dev/null
exit=0 stdout_bytes=0
{"ts":"2026-12-02T06:19:36.361Z","level":"info","msg":"server started","tools":9,"staffId":"stf_a_cw"}
{"ts":"2026-12-02T06:19:36.362Z","level":"info","msg":"shutting down","reason":"stdin closed"}
$ npm test
 Test Files  16 passed (16)
      Tests  186 passed (186)
$ npm run db:reset && npm run demo
reset complete: 2 nonprofits, 6 staff, 5 participants, 3 funds
request req_3e5826c7-6d82-4112-a63b-57dc2e913ccc status=paid
fund_a1 allocation=10000.00 committed=0.00 paid=300.00 available=9700.00
payment retry outcome=already_applied same_payment_id=true
history: submitted → approved → paid
DEMO OK
```

The PostgreSQL image layers were already cached locally, so `docker compose up` didn't download them from the registry during this run. Pulling the pinned digest from scratch was done earlier in the session, and the resolved digest matched `docker-compose.yml`.

## Test results (final run, main checkout)

```text
$ npm run typecheck
ok
$ npm test
 Test Files  16 passed (16)
      Tests  186 passed (186)
   Duration  8.40s
```

| File | Tests | What it covers |
|---|---|---|
| `unit/money` | 14 | Cents formatting, safe-integer parsing, balance arithmetic |
| `unit/permissions` | 28 | The full 9 × 3 role matrix |
| `unit/envelope` | 9 | FR-035 check order, error envelope, no detail leaks |
| `unit/schemas` | 9 | Field limits, strict inputs, no identity fields |
| `integration/schema-guards` | 12 | CHECK constraints, tenant FKs, unique payment, enum, triggers |
| `integration/workflow` | 5 | AS-1.1 to AS-1.4 |
| `integration/funding` | 5 | AS-2.1 (sequential) to AS-2.4, $0 available |
| `integration/concurrency` | 4 | AS-2.1 (concurrent), AS-4.3 ×2, SC-002 stress |
| `integration/retries` | 5 | AS-4.1, 4.2, 4.4, 4.6, Rev. 3 note |
| `integration/idempotency` | 7 | AS-4.7 to AS-4.9, scoping, unused key, forced 5-way race |
| `integration/validation` | 37 | AS-5.1 to AS-5.6 |
| `integration/auth` | 19 | AS-5.7 to AS-5.13 |
| `integration/tenancy` | 9 | AS-5.14 to AS-5.17 |
| `integration/reject` | 10 | AS-3.1 to AS-3.4, AS-4.5, approve-vs-reject race |
| `integration/reads` | 7 | AS-6.1 to AS-6.4, filters |
| `e2e/stdio` | 6 | Discovery (exactly 9 tools), full flow, UNAUTHENTICATED, FORBIDDEN, unknown tool |

The concurrency-sensitive files were also run with `--repeats 4` (5 runs each): `concurrency`, `idempotency` and `reject`. All passed.

## How competing approvals are handled, and how it was verified

**Mechanism** (plan.md §Transactions). An approval runs in one READ COMMITTED transaction:

1. Read the request's (immutable) fund and amount.
2. `SELECT … FROM funds … FOR UPDATE`.
3. `SELECT status … FROM assistance_requests … FOR UPDATE`.
4. If already approved or paid, return `already_applied`.
5. `UPDATE funds SET committed_cents = committed_cents + amt WHERE allocation − committed − paid >= amt`. Zero rows updated means `INSUFFICIENT_FUNDS`.
6. Update the request status and append a history entry.

A competing transaction blocks at step 2. When the lock is granted, PostgreSQL re-reads the newest committed row, so the competitor sees the first reservation. `CHECK (committed_cents + paid_cents <= allocation_cents)` is an independent database guard.

**Verification.**

- `tests/integration/concurrency.test.ts` holds the fund lock from a third connection, starts two $300 approvals against $500 on separate connections, and waits until `pg_stat_activity` and `pg_blocking_pids()` show both blocked. It then releases the lock and asserts exactly one `applied` and one `INSUFFICIENT_FUNDS`, statuses {approved, pending}, and $500 / $300 / $0 / $200.
- A 20-way stress test approves exactly 16 of 20 $30 requests.
- **Negative control:** with `FOR UPDATE` and the conditional `WHERE` removed, the test failed. The loser got `INTERNAL_ERROR` from the CHECK constraint instead of `INSUFFICIENT_FUNDS`. Details are in `docs/ai-workflow.md`, example 3.

## Known limitations

- **Identity is a launch-time fixture** (`EAF_STAFF_ID`). There's one identity per server process (A-02). Production OAuth is designed only (plan.md §Production design), not implemented, as the assignment specifies.
- **No pagination** on list tools (A-11, small volumes).
- **Simulated payments only.** There are no partial payments, failures, refunds, cancellations or withdrawals. `payment_status` has the single value `completed`.
- **Business questions still open.** Q-03, Q-04, Q-05, Q-07 and Q-09 run on working assumptions (no per-participant limits, no separation-of-duties rule beyond roles, fixed allocations, no withdrawal). Each needs business confirmation.
- **Failure messages.** If the database overspend guard ever fires (only possible if the application guard has a bug), the caller sees a generic `INTERNAL_ERROR`. The details go to the stderr log.
- **Tests run serially** against one shared test database (about 8 seconds in total). They can't run in parallel with another `npm test` on the same database.
- **No linter or formatter** is configured. Type checking is strict.
- **No project constitution** was ratified (`.specify/memory/constitution.md` is still the template). The plan's gates G1–G8 were used instead.

## Checks not run

- Windows and Linux hosts. Only macOS (arm64) was exercised.
- Node 24 or later. Only Node 22.23.3 was exercised.
- A connection to a real MCP host application, such as a desktop assistant. Clients were the SDK `Client` in tests and the demo.
- Load or performance testing beyond the 20-way concurrency test.

## Deferred work and next priorities

1. Run on HTTP (Streamable HTTP) as an OAuth 2.1 resource server: token validation, a staff-membership mapping table, and per-nonprofit selection (plan.md design).
2. Confirm the open business questions above. Add any limits or separation-of-duties rules through spec revisions.
3. CI pipeline: `npm ci`, a database service, `typecheck`, `npm test` and `demo`, plus lint and format.
4. Pagination and date filters for `list_requests`.
5. An audit log of refused attempts (authentication and authorization failures), kept separate from business history (Q-08 decided business history covers successful changes only).

## Specification revisions

| Revision | Change | Reason |
|---|---|---|
| Spec 1 | Initial specification | Saved before implementation |
| Spec 2 | Clarifications: retries return already_applied; key scope; history entries; rejection reason required | `/speckit-clarify` business decisions |
| Spec 3 | FR-041: a retry with a different note or reason keeps the original text | Gap found during planning (plan C-7) |
| Plan 3 | `payments.status` enum (`completed`) | Requested by the user after the task list; no business-rule change |

No business behavior changed during implementation, so no further spec revision was needed.
