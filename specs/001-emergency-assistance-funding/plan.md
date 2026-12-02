# Implementation Plan: Emergency Assistance Funding

**Branch**: `001-emergency-assistance-funding` (the project is not a git repository) | **Date**: 2026-12-02 | **Spec**: [spec.md](spec.md) (Revision 3)

**Input**: Feature specification from `specs/001-emergency-assistance-funding/spec.md`. Source brief: `assignment.md`.

**Artifacts**: [research.md](research.md) · [data-model.md](data-model.md) · [contracts/mcp-tools.md](contracts/mcp-tools.md) · [quickstart.md](quickstart.md)

## Summary

The deliverable is a headless MCP server over stdio for Community Bridge's emergency assistance workflow:

- Case workers submit requests.
- Program managers approve (which reserves funds) or reject.
- Finance records one simulated full payment.
- Everyone reads requests and funding summaries within their own nonprofit.

Technical approach:

- Node 22 with TypeScript, `@modelcontextprotocol/sdk` 1.32.2 (low-level `Server`), Zod 4 for validation and published JSON Schemas, and PostgreSQL 17 through `pg`.
- Each write is one READ COMMITTED transaction. It locks rows in the order **fund, then request**, and guards money with conditional updates and `CHECK` constraints.
- Money is integer cents end to end.
- Every tool returns one result envelope, so success and error results both match the published output schema.
- Identity comes from a launch-time fixture (`EAF_STAFF_ID`). It is resolved to a role and nonprofit on every call.

The spec is the source of truth for business behavior. This plan adds no business rules. The conflicts found while planning, and how each is resolved, are listed below.

## Technical Context

**Language/Version**: TypeScript 5.9.3 on Node.js 22 LTS (`engines: >=22.12 <23`, `.nvmrc` = 22). See [research.md](research.md) R-01.

**Primary Dependencies** (exact versions, committed `package-lock.json`, installed with `npm ci`):

- `@modelcontextprotocol/sdk` 1.32.2
- `zod` 4.6.7
- `pg` 8.23.1
- `tsx` 4.23.15
- dev: `vitest` 5.1.2, `typescript` 5.9.3, `@types/pg` 8.23.1, `@types/node` 22.x

The SDK and Zod are compatible. The SDK declares `zod ^3.25 || ^4.0` and supports `outputSchema` and `structuredContent`. Its behaviors that matter here are recorded in R-03.

**Storage**: PostgreSQL 17 (`postgres:17.<minor>-alpine` pinned by tag plus digest in `docker-compose.yml`), started with Docker Compose. Plain SQL migrations live in `migrations/` and are applied by a small runner that tracks them in `schema_migrations`. Amounts are stored as `integer` or `bigint` cents.

**Testing**: Vitest 5.1.2 at three levels: unit (no database), integration (real PostgreSQL in the `eaf_test` database, with test files run one at a time) and e2e (SDK `Client` over a real `StdioClientTransport` to `dist/index.js`).

**Target Platform**: a local developer machine (macOS or Linux) with Docker. The server is a stdio child process started by an MCP client.

**Project Type**: a single-project headless MCP server, with a CLI demo client.

**Performance Goals**: no throughput target (A-11). Correctness under concurrency is the goal: SC-002 requires 20 simultaneous approvals against one fund with no overspend.

**Constraints**:

- Exact cents, with no floating-point arithmetic.
- stdout is reserved for MCP. Logs go to stderr.
- Reset is separate from startup.
- Within the 3-hour active-work limit (A-01).
- Out of scope: UI, REST endpoints, real payments, OAuth, hosting, LLM integration, MCP resources and prompts.

**Scale/Scope**: 2 synthetic nonprofits, 6 staff, about 5 participants, 3 funds, and fewer than 10,000 requests per nonprofit. 9 MCP tools.

## Constitution Check

*GATE: must pass before Phase 0 research, and is re-checked after Phase 1 design.*

`.specify/memory/constitution.md` is still the unratified template, so it defines no project principles. As a substitute, this plan gates on the non-negotiables from `assignment.md` and the spec:

| Gate | Source | Pre-design | Post-design |
|---|---|---|---|
| G1. Spec saved before code, and revisions recorded | assignment §1, spec Revision History | ✅ Revisions 1 and 2 saved, no code written | ✅ No business rule changed. The proposed spec addendum is listed under Unresolved decisions. |
| G2. Exact cents only | FR-025 | ✅ | ✅ integer/bigint, safe-integer parsing (R-07) |
| G3. Atomic approval, no overspend | FR-022 | ✅ | ✅ Fund row lock, conditional update and CHECK constraint (§Transactions) |
| G4. At most one financial effect per action | FR-041 to FR-043 | ✅ | ✅ Status re-checked under lock, `UNIQUE(request_id)`, idempotency index |
| G5. Nonprofit isolation | FR-034 | ✅ | ✅ Every query scoped, plus composite FKs |
| G6. Identity from the server only, never from arguments | FR-030, FR-033 | ✅ | ✅ `EAF_STAFF_ID`, strict schemas |
| G7. Failures leave state unchanged | FR-040 | ✅ | ✅ Checks before the transaction plus ROLLBACK, verified by snapshot comparison |
| G8. Scope and time box | assignment, A-01 | ✅ | ✅ Phase budget below. Optional items are marked as cut-first. |

Result: **PASS**. There are no violations, so Complexity Tracking is empty.

## Conflicts Found and Resolutions

None of these changes a business rule. Each one was resolved in favor of the spec, or below the level of the spec.

| # | Conflict | Resolution |
|---|---|---|
| C-1 | FR-035 requires the role check before input validation, and FR-044 requires a structured `VALIDATION_ERROR` with field names. The SDK's `McpServer.registerTool` validates input *before* the handler and returns plain text. | Use the low-level `Server` with custom `tools/list` and `tools/call` handlers that run the FR-035 order. Publish the JSON Schema generated from the same Zod schemas (R-03). |
| C-2 | The SDK client validates `structuredContent` against `outputSchema` even on `isError` results. | A single result envelope `{ok, outcome?, data?, error?}` is every tool's `outputSchema` ([contracts](contracts/mcp-tools.md) §1.3). |
| C-3 | This prompt's tool list leaves out listing requests, but the spec's FR-052 requires it. | The spec wins: add `list_requests`. |
| C-4 | This prompt's entity list leaves out history, but the spec's FR-014 (clarified) requires it. | The spec wins: add the `request_events` table. |
| C-5 | This prompt requires a payment retry to return the existing payment ID. FR-041 says only "returns current state". | Compatible: the `record_payment` result always includes `payment.id`. No spec change. |
| C-6 | The assignment says "reject missing or unknown identities". It could be read as refusing to start. | The spec's FR-031 already decides this: the server starts and lists tools, and every tool call returns `UNAUTHENTICATED`. No change. |
| C-7 | The spec didn't say what happens when an approval or rejection is retried with a *different* note or reason. | **Resolved in spec Revision 3 (FR-041)**: the original value is kept and the new one is ignored (`already_applied`). |

## Project Structure

### Documentation (this feature)

```text
specs/001-emergency-assistance-funding/
├── spec.md              # Revision 3 (source of truth for behavior)
├── plan.md              # this file
├── research.md          # Phase 0 decisions R-01…R-10
├── data-model.md        # Phase 1 schema, constraints, invariants
├── quickstart.md        # Phase 1 planned commands / acceptance script
├── contracts/
│   └── mcp-tools.md     # Phase 1 MCP tool contracts
├── checklists/requirements.md
└── tasks.md             # created by /speckit-tasks (not by this command)
```

### Source Code (repository root)

```text
package.json  package-lock.json  .npmrc  .nvmrc  tsconfig.json  vitest.config.ts
docker-compose.yml  docker/init.sql  .env.example  README.md
migrations/
└── 001_init.sql                 # tables, CHECKs, composite FKs, indexes, triggers
src/
├── index.ts                     # stdio entry point: config, logger, Server, StdioServerTransport
├── config.ts                    # env parsing (DATABASE_URL, EAF_STAFF_ID, LOG_LEVEL)
├── log.ts                       # JSON-lines logger writing to process.stderr only
├── db/
│   ├── pool.ts                  # pg Pool; int8 → string; toSafeCents()
│   ├── tx.ts                    # withTransaction(fn): BEGIN / COMMIT / ROLLBACK, release client
│   └── migrate.ts               # applies migrations/*.sql, tracks schema_migrations
├── domain/
│   ├── errors.ts                # BusinessError(code, message, extras)
│   ├── money.ts                 # cents ↔ "300.00" (integer arithmetic only)
│   └── types.ts                 # Role, Status, Purpose, Caller
├── auth/
│   ├── identity.ts              # resolveCaller(staffId) → Caller | UNAUTHENTICATED
│   └── permissions.ts           # role matrix per tool → FORBIDDEN
├── services/
│   ├── requests.ts              # submit / approve / reject / pay (transactions)
│   └── queries.ts               # participants, funds, get/list requests, summary
└── mcp/
    ├── schemas.ts               # Zod input + output (envelope) schemas
    ├── tools.ts                 # tool registry: name, description, roles, schemas, handler
    ├── dispatch.ts              # FR-035 pipeline → envelope; used by server and tests
    └── server.ts                # low-level Server: tools/list, tools/call
scripts/
├── reset.ts                     # migrate + truncate + seed (separate from startup)
├── seed-data.ts                 # synthetic fixtures for np_a / np_b
└── demo.ts                      # SDK Client over stdio, three identities, no LLM
tests/
├── helpers/                     # db reset, snapshot(), reconcile(), dispatchAs(staffId)
├── unit/                        # money, schemas, permissions, envelope
├── integration/                 # workflow, funding, retries, idempotency, concurrency,
│                                #   validation, auth, tenancy, schema-guards
└── e2e/stdio.test.ts            # spawn dist/index.js via StdioClientTransport
docs/
├── traceability.md              # FR/AS → code → test, filled during implementation
└── ai-workflow.md               # three real AI-assistance examples
```

**Structure decision**: a single project. Tool handlers stay thin. `services/*` owns transactions and business rules. `mcp/dispatch.ts` is the one place that enforces the FR-035 order and builds the envelope. Integration tests call `dispatch` directly: the same code path as MCP, minus the transport. The e2e test covers the transport.

## Architecture

| Component | Responsibility | Must not |
|---|---|---|
| `index.ts` (stdio server) | Read config. Create the pg pool, logger and `Server`. Connect `StdioServerTransport`. Close the pool on SIGINT/SIGTERM. | Write anything to stdout itself, run migrations or seed |
| `mcp/server.ts` | `tools/list`: return the 9 tools with JSON Schemas from `z.toJSONSchema`. `tools/call`: look up the tool (unknown name → JSON-RPC `InvalidParams`), then call `dispatch`. | Contain business logic |
| `mcp/dispatch.ts` | Run, in order: resolve the caller (FR-030/031), check the role (FR-032), parse with strict Zod (FR-033), call the handler, and map `BusinessError` to an `isError` envelope. Unexpected errors become `INTERNAL_ERROR` with a generic message and a stderr log. | Trust any identity-like argument |
| `auth/identity.ts` | `SELECT id, nonprofit_id, role, display_name FROM staff WHERE id=$1` on **every call** → `Caller`. | Cache across calls or accept a role from arguments |
| `auth/permissions.ts` | The static map from tool to allowed roles ([contracts](contracts/mcp-tools.md) §3). | |
| `services/requests.ts` | The four write workflows, each inside `withTransaction` using the lock order and conditional updates below. Every SQL statement includes `nonprofit_id = caller.nonprofitId`. | Run any query without a nonprofit filter |
| `services/queries.ts` | Read-only queries scoped by `nonprofit_id`. Available is calculated in SQL. Aggregates are cast `::bigint` and parsed with `toSafeCents`. | |
| `db/*` | The pool, transaction helper, migration runner and safe integer parsing. | |
| `log.ts` | Structured JSON lines to **stderr** with tool, staff ID, outcome and duration. No request descriptions or other personal data. | Write to stdout |

## Transactions and Concurrency

**Isolation**: READ COMMITTED (the default) for every transaction. **Lock order** for every write that touches money: **1. the `funds` row, then 2. the `assistance_requests` row**, both with `SELECT … FOR UPDATE`. The fund ID and amount are read first *without* a lock. That is safe because they never change (FR-006, enforced by the immutability trigger).

Identity, role and input checks (FR-035 steps 1–3) finish **before** `BEGIN`. Unauthorized or invalid calls therefore never open a write transaction.

### Approve (`approve_request`)

```text
BEGIN
 1  SELECT fund_id, amount_cents FROM assistance_requests
      WHERE id=$req AND nonprofit_id=$np                         -- none → NOT_FOUND
 2  SELECT allocation_cents, committed_cents, paid_cents FROM funds
      WHERE id=$fund AND nonprofit_id=$np FOR UPDATE              -- LOCK 1 (fund)
 3  SELECT status, … FROM assistance_requests
      WHERE id=$req AND nonprofit_id=$np FOR UPDATE               -- LOCK 2 (request); status read here
 4  approved|paid → COMMIT (no writes) → already_applied ; rejected → ROLLBACK → INVALID_TRANSITION
 5  UPDATE funds SET committed_cents = committed_cents + $amt
      WHERE id=$fund AND allocation_cents - committed_cents - paid_cents >= $amt
      RETURNING …                                                 -- 0 rows → ROLLBACK → INSUFFICIENT_FUNDS
 6  UPDATE assistance_requests SET status='approved', decided_by_staff_id=$me, decided_at=now(), approval_note=$note
      WHERE id=$req AND status='pending'                          -- must affect exactly 1 row
 7  INSERT INTO request_events (… 'approved', 'pending' → 'approved' …)
COMMIT → applied, with the request and fund balance
```

Availability is read in step 2, from the locked row, and enforced again in the `WHERE` of step 5. The `CHECK (committed_cents + paid_cents <= allocation_cents)` constraint is a third guard: if application logic ever let an overspend through, the transaction would fail and roll back.

### Two $300 approvals compete for $500 (AS-2.1)

`fund_a2` starts at allocation 50,000 / committed 0 / paid 0. `R2` and `R3` are each 30,000 and pending. T1 (approve R2) and T2 (approve R3) start at the same moment on separate connections.

| Time | T1 (R2) | T2 (R3) |
|---|---|---|
| t1 | step 2: locks `fund_a2` and reads committed 0 | |
| t2 | | step 2: `FOR UPDATE` on `fund_a2` **blocks** behind T1 |
| t3 | steps 3–7: R2 becomes approved, committed set to 30,000. COMMIT, which releases the lock. | |
| t4 | | Lock granted. Under READ COMMITTED, PostgreSQL **re-reads the newest committed version** of the locked row, so T2 sees committed **30,000**. Available is 50,000 − 30,000 − 0 = 20,000, which is less than 30,000. |
| t5 | | step 5 updates 0 rows, so ROLLBACK → `INSUFFICIENT_FUNDS`. R3 is unchanged (**pending**), and no event is written. |

Final state: one Approved, one Pending, `fund_a2` = 50,000 / **30,000** / 0 / **20,000** available. If T2 gets the lock first, the roles swap, and the totals are the same. Both requests can never succeed: the second transaction can't read the fund until the first has committed or rolled back, and it then sees the committed reservation.

### Reject (`reject_request`)

`BEGIN` → `SELECT … FROM assistance_requests WHERE id=$req AND nonprofit_id=$np FOR UPDATE` (the request lock only, no fund lock, because no money moves) → status check → `UPDATE … SET status='rejected', rejection_reason=$reason … WHERE status='pending'` → `rejected` event → `COMMIT`.

Deadlocks can't happen. Approve and pay take fund then request. Reject takes only the request and never waits for a fund lock while holding it, so no lock cycle is possible. A rejection and an approval racing on the same request serialize on the request lock. The loser sees the winner's status: it gets `INVALID_TRANSITION` if the other decision won, or `already_applied` if the same decision won.

### Pay (`record_payment`)

```text
BEGIN
 1  SELECT fund_id, amount_cents … WHERE id=$req AND nonprofit_id=$np        -- none → NOT_FOUND
 2  SELECT … FROM funds WHERE id=$fund AND nonprofit_id=$np FOR UPDATE      -- LOCK 1
 3  SELECT status … FROM assistance_requests WHERE id=$req … FOR UPDATE    -- LOCK 2
 4  paid → SELECT * FROM payments WHERE request_id=$req → COMMIT → already_applied (same payment id)
    pending|rejected → ROLLBACK → INVALID_TRANSITION
 5  INSERT INTO payments (nonprofit_id, request_id, amount_cents=$amt, recorded_by_staff_id, reference)   -- status defaults to 'completed'
      RETURNING id
 6  UPDATE funds SET committed_cents = committed_cents - $amt, paid_cents = paid_cents + $amt
      WHERE id=$fund AND committed_cents >= $amt                    -- must affect exactly 1 row
 7  UPDATE assistance_requests SET status='paid' WHERE id=$req AND status='approved'   -- exactly 1 row
 8  INSERT INTO request_events (… 'paid', 'approved' → 'paid' …)
COMMIT → applied, with the request, payment and fund
```

The status change, the single payment row and the fund movement commit together or not at all. On `fund_a1`, before payment: 1,000,000 / 30,000 / 0, so available is 1,000,000 − 30,000 − 0 = **970,000**. After: 1,000,000 / 0 / 30,000, so available is 1,000,000 − 0 − 30,000 = **970,000**. The same 30,000 leaves committed and enters paid, and available subtracts both, so it doesn't change (FR-023): **$300 paid, $0 committed, $9,700 available**.

### Submit (`submit_request`)

```text
BEGIN
 1  participant and fund exist WHERE nonprofit_id=$np               -- otherwise NOT_FOUND (the composite FK is the backstop)
 2  INSERT INTO assistance_requests (…) VALUES (…)
      ON CONFLICT (nonprofit_id, submitted_by_staff_id, idempotency_key) WHERE idempotency_key IS NOT NULL
      DO NOTHING RETURNING *
 3a inserted → INSERT 'submitted' event → COMMIT → applied
 3b not inserted → SELECT existing by key → compare participant, fund, purpose, trimmed description, amount
      equal → COMMIT → already_applied (existing request, current status)
      different → ROLLBACK → IDEMPOTENCY_CONFLICT
```

No fund row is touched (FR-005).

### Retry cases

| Case | Mechanism | Result | Enforced by |
|---|---|---|---|
| Two submissions at once with the same key and payload | The second `INSERT … ON CONFLICT` waits for the first transaction to commit, then hits the conflict and reads the committed row | One request is created. One call returns `applied`, the other `already_applied` with the same `id`. | Partial unique index `ux_request_idem` |
| Key reused with a different payload | Step 3b finds a difference | `IDEMPOTENCY_CONFLICT`, nothing created | Unique index plus the field comparison |
| Submission without a key | `NULL` keys never conflict | A new pending request on every call | The index is partial (`WHERE idempotency_key IS NOT NULL`) |
| Repeated approval or rejection | Status read under the request lock | `already_applied`, no second reservation or event | Lock, conditional `UPDATE … WHERE status='pending'` |
| Approval retried after payment | The locked status is `paid` | `already_applied`, current status `paid`, funds untouched | Same |
| Payment retried after the original commit succeeded but its response was lost | The locked status is `paid`, so the existing payment row is selected | `already_applied` with the **original `payment.id`** and the same balances | `payments.request_id UNIQUE`, status check under lock |
| Two payments at once | The second blocks on the fund lock, then sees `paid` | Exactly one payment row | Same, plus `UNIQUE` as a backstop |
| Invalid transition, unauthorized action, insufficient funds | Checks run before `BEGIN`, or `ROLLBACK` | Business state unchanged (FR-040). Tests compare full table snapshots. | Transaction atomicity |

**What is checked before an `already_applied` result is returned**:

1. The identity is valid.
2. The role is allowed for the tool.
3. The input is valid, so `reject_request` still needs a valid reason.
4. The request exists in the caller's nonprofit.
5. The status was read **under the row lock**, so it isn't stale.
6. For payments, the existing payment row was read.

Only then is the current state returned, and nothing is written.

**Database constraints behind these guarantees**: `CHECK` on committed, paid and the allocation sum; `CHECK` on status values and on consistency between status and decision fields; `UNIQUE(payments.request_id)`; the composite FK that ties the payment amount to the request amount; the partial idempotency index; composite tenant FKs; the immutability trigger on requests; and the append-only trigger on events ([data-model.md](data-model.md)).

## Identity, Permissions and Production Security

**Fixture identity (in scope)**:

- The MCP client config, the demo or the e2e test launches `node dist/index.js` with `EAF_STAFF_ID=<staff id>`. That launch environment is the trusted channel (A-02).
- On each `tools/call`, `resolveCaller` reads the staff row and returns `{staffId, nonprofitId, role}`.
- If the variable is missing, empty or doesn't match a staff row, the result is `UNAUTHENTICATED`. The server still starts and answers `tools/list`. Reads are refused too (FR-031).
- Role and nonprofit checks apply to reads, writes and **retries** alike. An `already_applied` result is only reachable after the role and nonprofit checks pass.

**Foreign and unknown IDs**: every lookup includes `nonprofit_id = caller.nonprofitId`. A row belonging to another nonprofit is simply not returned, so the caller gets the same `NOT_FOUND` message as for an ID that doesn't exist. There is no separate "exists but forbidden" path that would reveal the record. In list filters, a foreign ID just returns no rows.

**Arguments and stored text grant nothing**:

- Input schemas are strict, so `role`, `nonprofitId`, `staffId` or `status` in write arguments get `VALIDATION_ERROR`.
- No code path reads permissions from request text.
- Descriptions and reasons are stored and returned verbatim as data (AS-5.13).
- MCP prompts and resources aren't exposed.

**Production design (not implemented)**:

1. **Transport**: Streamable HTTP over TLS. The MCP server acts as an OAuth 2.1 *resource server* for the organization's existing authorization server. It publishes Protected Resource Metadata (RFC 9728) naming that authorization server and returns `401` with `WWW-Authenticate` pointing to that metadata. Clients get tokens through the authorization server (authorization code with PKCE), with the MCP server's URL as the RFC 8707 `resource` / audience.
2. **Token validation on every request**: check the JWT signature against the authorization server's JWKS (cached, refreshed when the key ID rotates), `iss`, `aud` equal to this server, `exp` and `nbf` with small clock skew, and the required scope (e.g. `eaf.tools`). Introspection (RFC 7662) is used instead for opaque tokens. Tokens are never passed through to downstream services. Invalid tokens get `401`, and insufficient scope gets `403`.
3. **Mapping callers to the business**: the token proves *who* the caller is (`iss` + `sub`). *What* they can do comes from our database: a `staff_memberships(issuer, subject, nonprofit_id, role, active)` table replaces `EAF_STAFF_ID`. If a person belongs to several nonprofits, they choose a nonprofit per session, and that choice is checked against their memberships. Token claims never grant roles directly, so revoking access is one database update. The rest of the pipeline (FR-032 to FR-035, composite FKs) is unchanged.
4. **Operations**: per-subject rate limits, an audit log of authentication failures separate from business history, secrets in a vault, and least-privilege database credentials for the application role.

## Verification Plan

The test helpers are:

- `resetDb()`: truncate and reseed.
- `snapshot()`: all rows of `assistance_requests`, `payments`, `request_events` and `funds`, ordered. Used to prove "state unchanged" (SC-006).
- `reconcile()`: checks FR-027 for every fund. Asserted in `afterEach` for every integration test (SC-005).
- `dispatchAs(staffId, tool, args)`: the in-process tool dispatcher.

### Requirement → component → test map

`docs/traceability.md` holds the final version, with real file and line references and pass or fail results.

| Area | Requirements / scenarios | Component | Planned test file |
|---|---|---|---|
| Submission and validation | FR-001 to FR-006, FR-026, FR-033; AS-1.1, AS-5.1 to AS-5.6 | `services/requests.ts` submit, `mcp/schemas.ts` | `integration/workflow`, `integration/validation`, `unit/schemas` |
| State transitions | FR-010 to FR-013; every cell of the FR-012 table; AS-3.1 to AS-3.4, AS-4.6 | `services/requests.ts` | `integration/workflow` (table-driven over FR-012) |
| History | FR-014; AS-6.4 | `services/requests.ts`, `queries.ts` | `integration/workflow` |
| Funding calculations | FR-020, FR-021, FR-023 to FR-025, FR-027; AS-1.2, AS-1.3, AS-6.3 | `services/*`, `domain/money.ts` | `integration/funding`, `unit/money`, `reconcile()` in afterEach |
| Insufficient funds | FR-021; AS-2.2 to AS-2.4 | approve | `integration/funding` |
| Competing approvals | FR-022, FR-043; AS-2.1, AS-4.3; SC-002 | approve plus fund lock | `integration/concurrency` |
| Approval and payment retries | FR-028, FR-041, FR-043; AS-4.1 to AS-4.5 | approve, reject, pay | `integration/retries`, `integration/concurrency` |
| Submission idempotency | FR-042; AS-4.7 to AS-4.9 | submit | `integration/idempotency` (sequential and concurrent) |
| Missing or unknown identity | FR-030, FR-031; AS-5.7, AS-5.8 | `auth/identity.ts`, `dispatch.ts` | `integration/auth`, `e2e/stdio` |
| Role restrictions and check order | FR-032, FR-035; AS-5.9 to AS-5.12 | `auth/permissions.ts`, `dispatch.ts` | `unit/permissions`, `integration/auth` |
| Arguments and text grant nothing | FR-033; AS-5.5, AS-5.13 | strict schemas | `integration/auth` |
| Cross-nonprofit access | FR-034, FR-064; AS-5.14 to AS-5.17 | every query, composite FKs | `integration/tenancy`, `integration/schema-guards` (raw cross-tenant inserts must fail) |
| Failures change nothing | FR-040; SC-006 | `withTransaction` | `snapshot()` before and after in every negative test |
| Reads | FR-050 to FR-053; AS-1.4, AS-6.1, AS-6.2 | `services/queries.ts` | `integration/workflow`, `integration/tenancy` |
| Platform | FR-060 to FR-063; SC-007 | `mcp/server.ts`, `index.ts`, `scripts/reset.ts` | `e2e/stdio`, demo |

### Competing-approvals test design (`integration/concurrency`)

1. Reset. Submit `R2` and `R3` (30,000 cents each) against `fund_a2` (50,000).
2. **Blocker**: connection C0 runs `BEGIN; SELECT 1 FROM funds WHERE id='fund_a2' FOR UPDATE;` and holds the lock.
3. Start `approve(R2)` and `approve(R3)` at the same time. Each runs on its **own** pool connection (C1, C2; pool max ≥ 3). Record each backend PID with `pg_backend_pid()`, through a test hook in `withTransaction`.
4. **Prove they contend for the same fund**: poll `SELECT pid FROM pg_stat_activity WHERE pid = ANY($pids) AND wait_event_type = 'Lock'` and `pg_blocking_pids(pid)` until both C1 and C2 are waiting and blocked by C0, with a 5-second timeout.
5. `COMMIT` C0, then await both approvals.
6. Assert:
   - exactly one result is `applied` and one is `INSUFFICIENT_FUNDS` (`requestedCents` 30,000, `availableCents` 20,000);
   - the statuses are {approved, pending};
   - `fund_a2` is 50,000 / 30,000 / 0 / 20,000;
   - there is exactly one `approved` event;
   - `reconcile()` passes.
7. **Stress variant (SC-002)**: 20 pending 3,000-cent requests against a fund with 50,000 cents available, approved concurrently. Expect exactly 16 approved, 4 `INSUFFICIENT_FUNDS`, and committed ≤ allocation. Cut-first if time is short.
8. **Negative control (a review step, not committed)**: temporarily remove `FOR UPDATE` and the conditional `WHERE` from approve, and confirm the test fails, either with an `INTERNAL_ERROR` from the CHECK constraint or with a wrong outcome. That proves the test detects the race. Record it in `docs/ai-workflow.md`.

The same pattern covers simultaneous duplicate payments (AS-4.3) and simultaneous identical-key submissions.

### End-to-end through MCP stdio (`e2e/stdio`)

- `globalSetup` runs `npm run build` and resets `eaf_test`.
- Spawn `dist/index.js` with the SDK `StdioClientTransport` three times (`stf_a_cw`, `stf_a_pm`, `stf_a_fin`), all pointing at the same database.
- Assert the following:
  - `tools/list` returns the 9 names, each with an `inputSchema` and an `outputSchema`;
  - submit → approve → pay → summary, with the AS-1 balances;
  - the payment retry returns the same `payment.id`;
  - with no `EAF_STAFF_ID`, `UNAUTHENTICATED` comes back as `isError` with a valid envelope;
  - with `stf_a_cw`, `approve_request` returns `FORBIDDEN`;
  - stderr is captured and nothing except JSON-RPC appears on stdout. The SDK would fail to parse anything else.

### Demo

`npm run demo` ([quickstart.md](quickstart.md) §6) is the reproducible, LLM-free client demonstration. It exits with a non-zero code if any value differs from the expected one.

## Implementation Phases and Gates

The budget covers the whole assignment: 3 hours of active work (A-01), including the spec and planning time already spent. Each gate must pass before the next phase starts. Actual times are recorded in the final submission, not estimated here.

| Phase | Depends on | Scope | Done when / verification gate | Budget |
|---|---|---|---|---|
| 0. Spec and plan | — | spec Revisions 1–2, this plan, `/speckit-tasks` | Checklist 16/16 passes. Tasks reference FR and AS IDs. | about 40 min |
| 1. Foundation | 0 | package and lockfile, tsconfig, compose (resolve the PG digest), `migrations/001_init.sql`, `db/*`, `reset.ts` and seed, logger | `npm ci`, `docker compose up --wait`, `npm run db:reset` and `npm run typecheck` all succeed. `integration/schema-guards` passes (overspend CHECK, composite FK rejects a cross-tenant insert, `UNIQUE(request_id)`). | 25 min |
| 2. Domain and workflows | 1 | `domain/*`, `auth/*`, `services/requests.ts`, `queries.ts`, `mcp/schemas.ts`, `mcp/dispatch.ts` | The unit tests and the workflow, funding, retries, idempotency, validation, auth and tenancy integration tests pass, with `reconcile()` and `snapshot()` asserted. | 45 min |
| 3. Concurrency proof | 2 | `integration/concurrency` (blocker, two connections) | The test passes 5 times in a row (`vitest --repeat`), and the negative control fails as expected. | 20 min |
| 4. MCP transport, e2e and demo | 2 | `mcp/server.ts`, `index.ts`, `e2e/stdio.test.ts`, `scripts/demo.ts` | e2e passes. `npm run db:reset && npm run demo` prints the expected final lines. stdout carries only protocol traffic. | 30 min |
| 5. Evidence and submission | 3, 4 | README (commands from the quickstart), `docs/traceability.md`, `docs/ai-workflow.md`, time log, limitations | Every command in the quickstart was run for real, and the results recorded truthfully, including any failures or checks that weren't run. | 20 min |

**What gets cut first if time runs short**, in order:

1. the SC-002 stress variant;
2. the request immutability and event append-only triggers (the application has no edit path anyway);
3. the `list_requests` filters, keeping an unfiltered list;
4. display strings in outputs.

The P1 stories (US1, US2, US4, US5) are never cut.

## AI-Assisted Delivery

**A bounded task for the coding agent** (one per phase or sub-phase). Each brief contains:

- **Goal and requirement IDs**, e.g. "Implement `approve_request` per FR-012, FR-021, FR-022, FR-041. Contract: contracts/mcp-tools.md §2.6."
- **Files allowed to change**, plus an explicit **out of scope** list: no schema changes, no new dependencies, no edits to spec.md.
- **The design to follow**: the relevant section of this plan, such as the Approve pseudo-SQL and lock order.
- **Acceptance checks**: the exact test names that must pass, plus `npm run typecheck`. The agent must paste the real command output, and it may not claim checks it didn't run.

**Review and independent verification** (done by me, not the agent):

1. Read the full diff against the brief. Reject anything outside the allowed files, any new dependency, or any query missing `nonprofit_id`.
2. Re-run the gate commands myself.
3. For money and concurrency code, apply the negative control (mutate, confirm the test fails, revert). Also query the database directly (`reconcile()`, `pg_stat_activity` during the concurrency test).
4. Check that the error codes and envelope match the contract.

**Evidence to capture** in `docs/ai-workflow.md`, written as the work happens and never made up:

1. **Requirements and specification**: for example, the clarify session (prompt excerpt, the 4 decisions) and the conflicts C-1 and C-2 found by reading the SDK source.
2. **Implementation planning or coding**: for example, the agent's approve transaction compared with the plan's lock order.
3. **Debugging or verification**: for example, the concurrency negative control or an e2e failure that was diagnosed.

Each example records the context or prompt excerpt, what changed, the independent evidence, and any correction that actually happened.

**Managing revisions**:

- `spec.md` Revision 1 stays recorded in its Revision History. Any business-rule change after this plan becomes a new spec revision row (with date, change and reason) **before** the code changes, plus a line in `docs/traceability.md`.
- Plan-level changes go in the revision log below.
- Actual time, test results, known limitations and deferred work belong only in the final submission. **No check in this plan has been run yet.**

## Unresolved Decisions Affecting Implementation

1. ~~C-7, retries with different text~~: **resolved** in spec Revision 3 (FR-041).
2. **PostgreSQL image digest**: resolved in Phase 1 with `docker pull postgres:17-alpine` and recorded in `docker-compose.yml`. No registry lookup was done during planning.
3. **Constitution**: `.specify/memory/constitution.md` is unratified. The gates above stand in for it. Run `/speckit-constitution` if formal principles are wanted.
4. **Time accounting**: the 3-hour budget includes the spec and planning time already spent. Actual elapsed time must be tracked by you, because it can't be inferred from these artifacts.

## Complexity Tracking

No constitution or gate violations. Nothing to justify.

## Plan Revision Log

| Revision | Date | Change | Reason |
|---|---|---|---|
| 1 | 2026-12-02 | Initial plan and Phase 0/1 artifacts | Generated from spec Revision 2 |
| 2 | 2026-12-02 | Marked C-7 resolved; the spec reference is now Revision 3 | Spec FR-041 addendum accepted |
| 3 | 2026-12-02 | Added `payments.status`, a PostgreSQL enum `payment_status` with the single value `completed`, to the data model, the contracts' `Payment` shape and tasks T007, T019, T028 and T034 | Requested for an explicit payment state that can be extended later. No business rule changed: simulated payments still never fail (A-13), and failures and refunds stay out of scope. |
