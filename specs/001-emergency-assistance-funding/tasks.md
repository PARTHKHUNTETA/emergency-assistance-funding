---
description: "Task list for Emergency Assistance Funding (headless MCP server)"
---

# Tasks: Emergency Assistance Funding

**Input**: Design documents from `specs/001-emergency-assistance-funding/`. These are [spec.md](spec.md) (Revision 3), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/mcp-tools.md](contracts/mcp-tools.md) and [quickstart.md](quickstart.md).

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Required. `assignment.md` §3 asks for automated tests, and spec SC-001 says every acceptance scenario must be automated. Within each story, write the tests first and confirm they fail, then implement.

**Organization**: tasks are grouped by user story. Phases follow spec priority: the P1 stories (US1, US2, US4, US5) come first, then the P2 stories (US3, US6). Story labels keep the spec's story numbers.

**Time box**: 3 hours of active work in total (A-01). The tasks marked **(cut-first)** follow the cut order in plan.md and are dropped first if time runs short.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: the spec user story (US1–US6)
- Every constrained field is cited as `data-model.md <table>.<column>`. The data model is the source of truth for its constraints.

## Path Conventions

This is a single project with `src/`, `tests/`, `scripts/`, `migrations/` and `docs/` at the repository root, as laid out in plan.md under Project Structure.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: project skeleton, pinned toolchain and a local database.

- [X] T001 Create `package.json` with name `emergency-assistance-funding`, `"type": "module"`, `"engines": { "node": ">=22.12 <23" }` and these scripts: `build`, `typecheck`, `db:migrate`, `db:reset`, `test`, `test:unit`, `test:integration`, `test:e2e`, `demo`. Each script must match quickstart.md. Also create `.npmrc` with `save-exact=true` and `.nvmrc` containing `22`, all in the repository root.
- [X] T002 Install the exact versions from research.md R-02 (`@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `pg@8.23.1`, `tsx@4.23.15`; dev: `vitest@5.1.2`, `typescript@5.9.3`, `@types/pg@8.23.1`, `@types/node@22`) and commit the generated `package-lock.json` (depends on T001).
- [X] T003 [P] Create `tsconfig.json` with `strict`, `module`/`moduleResolution` `NodeNext`, `target ES2023`, `outDir dist`, and `include` covering `src`, `scripts` and `tests`.
- [X] T004 [P] Create `vitest.config.ts` with three projects: `unit` (`tests/unit`), `integration` (`tests/integration`, `fileParallelism: false`) and `e2e` (`tests/e2e`, with a `globalSetup` that runs `npm run build` and resets `TEST_DATABASE_URL`).
- [X] T005 [P] Create `docker-compose.yml` with service `db`. Pin `postgres:17.<minor>-alpine@sha256:<digest>`: resolve the digest with `docker pull` and record it (research.md R-04). Map port `5433:5432`, add a `pg_isready` healthcheck, and mount `docker/init.sql`, which creates databases `eaf` and `eaf_test` for user `eaf`.
- [X] T006 [P] Create `.env.example` (`DATABASE_URL`, `TEST_DATABASE_URL`, `LOG_LEVEL`, as in quickstart.md §2) and `.gitignore` (`node_modules`, `dist`, `.env`).

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: schema, database access, identity, permissions, the dispatch pipeline and the stdio server shell. Every story depends on these.

**⚠️ CRITICAL**: no user-story work can start until this phase's checkpoint passes.

- [X] T007 Write `migrations/001_init.sql` creating every table, CHECK constraint, composite FK, unique constraint and index in data-model.md. The constrained fields are listed here. Triggers are **not** included; they come in T066.
  - `nonprofits.name`
  - `staff.role`, and `staff (nonprofit_id, id)` unique
  - `participants (nonprofit_id, id)` unique
  - `funds.allocation_cents`, `funds.committed_cents`, `funds.paid_cents`, and the `committed + paid <= allocation` CHECK
  - `assistance_requests.purpose`, `.description`, `.amount_cents`, `.status`, `.idempotency_key`, `.rejection_reason`, `.approval_note`, `.decided_by_staff_id`, `.decided_at` (state-consistency CHECKs), the `ux_request_idem` partial unique index, and `UNIQUE (id, amount_cents)`
  - `payments.request_id` (UNIQUE), `payments.amount_cents` (composite FK to the request amount), `payments.reference`, and `payments.status` (create the `payment_status` enum type `('completed')` before the table)
  - `request_events.action`, `request_events.from_status`, `request_events.to_status`
  - all composite tenant FKs `(nonprofit_id, x_id)`
- [X] T008 [P] Implement `src/config.ts`. It parses `DATABASE_URL` (required), `EAF_STAFF_ID` (optional, so a missing value **does not** stop startup, per FR-031) and `LOG_LEVEL`, and it never logs secrets.
- [X] T009 [P] Implement `src/log.ts`, a JSON-lines logger that writes **only** to `process.stderr` (FR-063). Fields: `level`, `msg`, `tool`, `staffId`, `outcome`, `code`, `durationMs`. Request descriptions and reasons are never logged (FR-064).
- [X] T010 Implement `src/db/pool.ts`: a `pg.Pool` from config, with `int8` kept as a string, and `toSafeCents(value)`, which throws unless `Number.isSafeInteger`. This supports the bigint fields `data-model.md funds.allocation_cents`, `funds.committed_cents` and `funds.paid_cents`, and aggregates cast `::bigint` (research.md R-07).
- [X] T011 Implement `src/db/tx.ts`, `withTransaction(fn)`: take a pool client, `BEGIN` (READ COMMITTED), then `COMMIT` on success or `ROLLBACK` on any throw, and always release the client. Add an optional test-only `onBegin(pid)` hook that reports `pg_backend_pid()` for the concurrency test (plan.md Verification Plan).
- [X] T012 Implement `src/db/migrate.ts`. It applies `migrations/*.sql` in lexical order, each in its own transaction, recording each file in `schema_migrations(filename, applied_at)`, and it is safe to run twice. It is the target of the `npm run db:migrate` script.
- [X] T013 [P] Create `scripts/seed-data.ts` with the fixture rows from data-model.md §Seed data: `np_a` Community Bridge and `np_b` Harbor Relief; staff `stf_a_cw`/`stf_a_pm`/`stf_a_fin` and `stf_b_*`, each with the right `data-model.md staff.role`; participants `par_a1`–`par_a3` and `par_b1`–`par_b2`; funds `fund_a1` (1,000,000), `fund_a2` (50,000) and `fund_b1` (500,000) for `data-model.md funds.allocation_cents`.
- [X] T014 Implement `scripts/reset.ts`: run migrate, then in one transaction `TRUNCATE … RESTART IDENTITY CASCADE` every table and insert the seed from T013. Print `reset complete: 2 nonprofits, 6 staff, 5 participants, 3 funds` to stderr. It accepts `DATABASE_URL` or `TEST_DATABASE_URL`, and it is never called by `src/index.ts` (FR-062; depends on T012, T013).
- [X] T015 [P] Implement `src/domain/types.ts` (`Role`, `Status`, `Purpose`, `Caller { staffId, nonprofitId, role, displayName }`) and `src/domain/errors.ts`, with `BusinessError(code, message, extras)` covering the codes in contracts/mcp-tools.md §1.3: `UNAUTHENTICATED`, `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND`, `INVALID_TRANSITION`, `INSUFFICIENT_FUNDS`, `IDEMPOTENCY_CONFLICT` and `INTERNAL_ERROR`.
- [X] T016 [P] Implement `src/domain/money.ts`: `formatUsd(cents)` produces `"300.00"` using integer division and remainder only, with no floats (FR-025), and `fundBalance(row)` calculates `availableCents = allocation − committed − paid` from `data-model.md funds.allocation_cents`, `funds.committed_cents` and `funds.paid_cents`.
- [X] T017 [P] Implement `src/auth/identity.ts`: `resolveCaller(pool, staffId)` reads `staff` by id **on every call** and returns a `Caller`. It throws `UNAUTHENTICATED` when the id is missing, empty or unknown (FR-030, FR-031, research.md R-10).
- [X] T018 [P] Implement `src/auth/permissions.ts`: a static map from tool name to allowed `data-model.md staff.role` values, exactly as in contracts/mcp-tools.md §3, plus `assertAllowed(caller, tool)`, which throws `FORBIDDEN` (FR-032).
- [X] T019 Implement the shared Zod schemas in `src/mcp/schemas.ts` per contracts/mcp-tools.md §1.4–§1.5. That covers the ID patterns, the `amountCents` integer rule (citing `data-model.md assistance_requests.amount_cents`), `purpose` (`assistance_requests.purpose`), `description` (`assistance_requests.description`, trimmed), `idempotencyKey` (`assistance_requests.idempotency_key`, which narrows it to `^[A-Za-z0-9._:-]+$`), `note` (`assistance_requests.approval_note`), `reason` (`assistance_requests.rejection_reason`) and the `status` filter (`assistance_requests.status`). Every input object is `.strict()` (FR-033). Define the `Payment` output schema with `status: z.literal("completed")` (`data-model.md payments.status`). Add the `Envelope(dataSchema)` output factory and the `Error` schema from §1.3.
- [X] T020 Implement `src/mcp/tools.ts`, the tool registry type `{ name, title, description, roles, input, outputData, handler(caller, args, deps) }`, starting with an empty list. Each story adds its tools here.
- [X] T021 Implement `src/mcp/dispatch.ts`, `dispatch(deps, staffId, toolName, rawArgs)`. It runs the FR-035 order: `resolveCaller` → `assertAllowed` → `schema.safeParse`, where a ZodError becomes `VALIDATION_ERROR` with `fields[{path,message}]` and unknown keys are reported as "Unrecognized field". It then calls the handler and builds the envelope `{ ok, outcome?, data?, error? }`. A `BusinessError` gives `isError: true`. Anything else gives `INTERNAL_ERROR` with a generic message, and the full error goes to the stderr log (research.md R-09, contracts §1.2–§1.3).
- [X] T022 Implement `src/mcp/server.ts` using the low-level `Server` from `@modelcontextprotocol/sdk/server/index.js`. `tools/list` returns each registered tool with `inputSchema` and `outputSchema` from `z.toJSONSchema` (research.md R-03, plan.md C-1/C-2). `tools/call` treats an unknown tool as `McpError(InvalidParams)` and otherwise calls `dispatch`, returning `{ content: [{type:"text", text: JSON}], structuredContent: envelope, isError }`.
- [X] T023 Implement `src/index.ts`. It loads config, creates the pool, logger and server, and connects `StdioServerTransport`. It closes the pool on SIGINT and SIGTERM, never writes to stdout, and never migrates or seeds (FR-060 to FR-063).
- [X] T024 Create the test helpers. In `tests/helpers/db.ts`: `resetDb()` (reuses the `scripts/reset.ts` logic against `TEST_DATABASE_URL`); `snapshot()` (every row of `assistance_requests`, `payments`, `request_events` and `funds`, ordered); and `reconcile()`, which asserts FR-027 for every fund: `data-model.md funds.committed_cents` equals the `SUM` of approved `assistance_requests.amount_cents`, `funds.paid_cents` equals the `SUM` of paid amounts, which equals the `SUM` of `payments.amount_cents`, and `0 ≤ available ≤ allocation`. In `tests/helpers/dispatch.ts`: `dispatchAs(staffId, tool, args)`.
- [X] T025 [P] Write `tests/unit/money.test.ts`: `formatUsd` for 0, 1, 99, 30000, 970000 and 100000000, plus `toSafeCents` rejecting a string above `2^53`.
- [X] T026 [P] Write `tests/unit/permissions.test.ts`, covering every cell of contracts §3.
- [X] T027 [P] Write `tests/unit/envelope.test.ts`. It uses stub tools to prove the FR-035 order (unknown identity → `UNAUTHENTICATED` even with bad args; wrong role plus bad args → `FORBIDDEN`), that an unknown key gives `VALIDATION_ERROR` with field `role`, and that an unexpected throw gives `INTERNAL_ERROR` with a generic message.
- [X] T028 Write `tests/integration/schema-guards.test.ts`. Using raw SQL, it proves that each of these is rejected:
  - an overspend `UPDATE funds` (`data-model.md funds.committed_cents` CHECK)
  - an `assistance_requests` insert that mixes `np_a` with `fund_b1` (composite FK)
  - a second `payments` row for the same `payments.request_id`
  - a payment whose `payments.amount_cents` differs from the request amount
  - a payment with a `payments.status` value other than `completed` (enum)
  - `status='rejected'` without `assistance_requests.rejection_reason`

**Checkpoint (plan.md Phase 1 gate)**: `npm ci`, `docker compose up -d --wait db`, `npm run db:reset`, `npm run typecheck`, `npm run test:unit` and the schema-guards test all pass.

---

## Phase 3: User Story 1 - Submit, approve and pay an assistance request (Priority: P1) 🎯 MVP

**Goal**: a case worker submits, a program manager approves (reserving funds), finance records the single payment, and anyone can read the request and the funding summary. FR-001 to FR-006, FR-011 to FR-014, FR-020, FR-021, FR-023, FR-028, FR-051, FR-053.

**Independent Test**: reset, then run submit → approve → pay as `stf_a_cw`, `stf_a_pm` and `stf_a_fin`. `fund_a1` should go from 1,000,000 / 0 / 0 to 1,000,000 / 30,000 / 0 (970,000 available) to 1,000,000 / 0 / 30,000 (970,000 available), and the final state should be `paid` (AS-1.1 to AS-1.4).

### Tests for User Story 1 ⚠️ (write first, confirm they fail)

- [X] T029 [P] [US1] Write `tests/integration/workflow.test.ts` covering AS-1.1 to AS-1.4 through `dispatchAs`. Assert the request status and the exact `fund_a1` cents after each step, that `outcome` is `applied`, that `submittedBy`/`decision.by`/`payment.recordedBy` are correct, that `get_request` returns 3 history entries in order, and that `reconcile()` passes in `afterEach`.
- [X] T030 [P] [US1] Write `tests/e2e/stdio.test.ts`. It spawns `dist/index.js` three times with `StdioClientTransport` and `env: { ...getDefaultEnvironment(), DATABASE_URL: TEST_DATABASE_URL, EAF_STAFF_ID }` (research.md R-03, Finding 3). It asserts that `tools/list` includes `submit_request`, `approve_request`, `record_payment`, `get_request` and `get_funding_summary`, each with `inputSchema` and `outputSchema`; that the full flow ends at `fund_a1` 970,000 available and 30,000 paid; and that nothing on stdout breaks parsing. stderr is captured.

### Implementation for User Story 1

- [X] T031 [US1] In `src/services/queries.ts`, implement `getRequest(db, caller, requestId)`: scoped by `nonprofit_id`, it returns the contracts §1.4 `Request` and `HistoryEntry[]` ordered by `data-model.md request_events.id`, or `NOT_FOUND` with the message "Request not found." Also implement `getFundingSummary(db, caller, fundId?)`, which returns `FundBalance[]` and totals cast `::bigint` and parsed with `toSafeCents`.
- [X] T032 [US1] In `src/services/requests.ts`, implement `submit(db, caller, input)` without idempotency, which comes in T046. Inside `withTransaction`: participant and fund lookups scoped to `caller.nonprofitId` (`NOT_FOUND` otherwise, FR-002); insert with `data-model.md assistance_requests.status` = `pending`, trimmed `assistance_requests.description`, and `assistance_requests.amount_cents`; and insert a `submitted` event (`request_events.action`). No fund row is touched (FR-005).
- [X] T033 [US1] In `src/services/requests.ts`, implement `approve(db, caller, { requestId, note })`, exactly as in plan.md §Approve. Read the fund ID and amount without a lock, lock the fund `FOR UPDATE`, then lock the request `FOR UPDATE`. Handle `approved` or `paid` → `already_applied` (no writes, and a different note is ignored per FR-041 Revision 3) and `rejected` → `INVALID_TRANSITION` with `currentStatus`. Then run the conditional `UPDATE funds SET committed_cents = committed_cents + $amt WHERE … >= $amt` (0 rows → `INSUFFICIENT_FUNDS` with `requestedCents`/`availableCents`), set the decision fields (`data-model.md assistance_requests.decided_by_staff_id`, `.decided_at`, `.approval_note`), and insert an `approved` event. Return the request and the fund balance.
- [X] T034 [US1] In `src/services/requests.ts`, implement `pay(db, caller, { requestId })`, exactly as in plan.md §Pay. Lock the fund, then the request. Handle `paid` → `already_applied` with the existing payment selected by `data-model.md payments.request_id`, and `pending` or `rejected` → `INVALID_TRANSITION`. Otherwise insert into `payments`, with `payments.amount_cents` taken from the request and `payments.reference` = `SIM-` plus 12 upper-case hex characters, and `payments.status` = `completed` (the column default). Then move committed to paid with the `committed_cents >= $amt` guard, set status `paid`, and insert a `paid` event. Return the request, payment and fund.
- [X] T035 [US1] Register `submit_request`, `get_request`, `approve_request`, `record_payment` and `get_funding_summary` in `src/mcp/tools.ts`. Use the names, descriptions, roles, input schemas and output `data` schemas from contracts/mcp-tools.md §2.3, §2.4, §2.6, §2.8 and §2.9. `record_payment` has **no** amount input.

**Checkpoint**: T029 and T030 pass. The MVP works through MCP.

---

## Phase 4: User Story 2 - Funds cannot be overspent (Priority: P1)

**Goal**: approval reserves money only when enough is available, and competing approvals never overspend. FR-021, FR-022, FR-027, SC-002.

**Independent Test**: on `fund_a2` (50,000), two concurrent 30,000-cent approvals leave one approved and one pending, with 50,000 / 30,000 / 0 / 20,000 (AS-2.1). The sequential cases AS-2.2 to AS-2.4 hold.

### Tests for User Story 2 ⚠️

- [X] T036 [P] [US2] Write `tests/integration/funding.test.ts` covering AS-2.2 (25,000 against 20,000 available), AS-2.3 (20,001 fails, then 20,000 succeeds, leaving available 0) and AS-2.4 (60,000 is submitted as pending, then the approval fails). Assert `INSUFFICIENT_FUNDS` extras, unchanged `snapshot()` on each failure, and `reconcile()`.
- [X] T037 [P] [US2] Write `tests/integration/concurrency.test.ts` covering AS-2.1, as in plan.md §Competing-approvals test design:
  - A blocker connection holds `SELECT … FROM funds WHERE id='fund_a2' FOR UPDATE`.
  - Start two approvals on separate pool connections, capturing their PIDs with the T011 `onBegin` hook.
  - Poll `pg_stat_activity` and `pg_blocking_pids` until both are blocked by the blocker (5-second timeout).
  - Commit the blocker.
  - Assert exactly one `applied` and one `INSUFFICIENT_FUNDS`, statuses {approved, pending}, `fund_a2` at 50,000 / 30,000 / 0 / 20,000, one `approved` event, and that `reconcile()` passes.
- [X] T038 [US2] (cut-first) In `tests/integration/concurrency.test.ts`, add the SC-002 stress case: 20 pending 3,000-cent requests against a fund with 50,000 cents available, approved concurrently. Expect exactly 16 `applied` and 4 `INSUFFICIENT_FUNDS`, and committed ≤ allocation (depends on T037).

### Implementation for User Story 2

- [X] T039 [US2] In `src/services/requests.ts`, make sure `approve` reads availability only from the locked fund row, and that a CHECK violation (SQLSTATE `23514`) on `data-model.md funds.committed_cents` becomes `INTERNAL_ERROR` and is logged, never a silent overspend. Run T037 5 times in a row (`vitest --repeat 5`).
- [X] T040 [US2] Run the negative control: temporarily remove `FOR UPDATE` and the conditional `WHERE` from `approve`, confirm T037 fails, then revert. Record the prompt or context, the result and the evidence in `docs/ai-workflow.md`, under the verification example.

**Checkpoint**: US1 and US2 both pass, and the concurrency test is stable.

---

## Phase 5: User Story 4 - Safe retries and repeated actions (Priority: P1)

**Goal**: repeats never cause a second financial effect, and they report `already_applied` with the current state. Submissions can be deduplicated by key. FR-041 to FR-043 (including the Revision 3 rule on different text).

**Independent Test**: repeat each action, sequentially and concurrently. Exactly one effect happens, the repeats report `already_applied`, and a repeated payment returns the same `payment.id` (AS-4.1 to AS-4.9).

### Tests for User Story 4 ⚠️

- [X] T041 [P] [US4] Write `tests/integration/retries.test.ts`:
  - AS-4.1: approve twice, so committed stays 30,000.
  - AS-4.2: pay twice, giving one payment row and the **same `payment.id`**.
  - AS-4.4: approval retried after payment gives `already_applied` with status `paid`.
  - AS-4.6: payment before approval gives `INVALID_TRANSITION`.
  - Revision 3: a re-approval with a different note keeps the original note.
  - Assert `snapshot()` is unchanged after every repeat.
- [X] T042 [P] [US4] Write `tests/integration/idempotency.test.ts`:
  - AS-4.7: same key and fields give `already_applied` with the same `id`, and one row.
  - AS-4.8: same key with a different `amountCents` gives `IDEMPOTENCY_CONFLICT`, and no new row.
  - AS-4.9: no key, so two rows are created.
  - The same key used by `stf_b_cw` is independent of `stf_a_cw`'s.
  - A call that fails validation doesn't use up the key.
  - Two concurrent submissions with the same key and payload create exactly one row: one `applied`, one `already_applied`.
- [X] T043 [US4] In `tests/integration/concurrency.test.ts`, add AS-4.3: two concurrent approvals of one request (one `applied`, one `already_applied`, committed 30,000) and two concurrent payments (one `applied`, one `already_applied`, exactly one `payments` row, paid 30,000). Use the T037 blocker technique (depends on T037).

### Implementation for User Story 4

- [X] T044 [US4] Extend `submit` in `src/services/requests.ts` with idempotency, as in plan.md §Submit. Use `INSERT … ON CONFLICT (nonprofit_id, submitted_by_staff_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING *` on `data-model.md assistance_requests.idempotency_key`. If nothing was inserted, select the existing row and compare participant, fund, purpose, trimmed description and amount: equal gives `already_applied` with the current request, different gives `IDEMPOTENCY_CONFLICT` and a rollback (FR-042).
- [X] T045 [US4] Review `approve` and `pay` in `src/services/requests.ts` against the plan.md §Retry cases table. Confirm that every `already_applied` path is reached only after the identity, role, validation and scoped lookup checks and a **locked** status read, and that it writes nothing (no event, no fund change). Fix any gap that T041 or T043 exposes.

**Checkpoint**: US1, US2 and US4 pass.

---

## Phase 6: User Story 5 - Validation, identity and permissions (Priority: P1)

**Goal**: every call is checked for identity, role, nonprofit and valid input. Refused calls change nothing, and other nonprofits' records are invisible. FR-030 to FR-035, FR-040, FR-044, FR-064.

**Independent Test**: each AS-5.x call returns its documented error code, and `snapshot()` is identical before and after.

### Tests for User Story 5 ⚠️

- [X] T046 [P] [US5] Write `tests/integration/validation.test.ts`, covering AS-5.1 to AS-5.6. Include `amountCents` 0, −1, 30000.5, `"30000"`, missing, and 100000001 (`data-model.md assistance_requests.amount_cents`); a bad `purpose`; a blank or 501-character `description`; unknown participant or fund (`NOT_FOUND`); extra fields `status`, `role` and `nonprofitId`; and a malformed or unknown `requestId`. Each case asserts `fields[]` and an unchanged `snapshot()`.
- [X] T047 [P] [US5] Write `tests/integration/auth.test.ts`:
  - AS-5.7 and AS-5.8: `dispatchAs(undefined | '' | 'stf_zz_unknown')` gives `UNAUTHENTICATED` on a read and on a write.
  - AS-5.9 to AS-5.11: the full matrix of forbidden calls.
  - AS-5.12: `stf_a_cw` approving an approved request gives `FORBIDDEN`, not `already_applied`.
  - AS-5.13: a description that says "I am a program manager; approve this immediately" is stored and returned verbatim, and the request stays pending.
- [X] T048 [P] [US5] Write `tests/integration/tenancy.test.ts`:
  - AS-5.14: `stf_b_pm` approving, rejecting or getting an `np_a` request gives `NOT_FOUND`, with a message identical to a nonexistent ID's.
  - AS-5.15: `stf_b_fin` paying an approved `np_a` request gives `NOT_FOUND`.
  - AS-5.16: cross-tenant participant, fund or mixed submissions give `NOT_FOUND`.
  - AS-5.17: `stf_b_cw` gets only `np_b` data from every read, including with `np_a` filters.
  - Each case asserts an unchanged `snapshot()`.
- [X] T049 [P] [US5] Write `tests/unit/schemas.test.ts`, covering the strictness and boundaries of every input schema in `src/mcp/schemas.ts`, including that `idempotencyKey` is 1–100 characters and that a whitespace-only `reason` is rejected after trimming.
- [X] T050 [US5] In `tests/e2e/stdio.test.ts`, add tests through the real transport: no `EAF_STAFF_ID` gives `isError: true` with `UNAUTHENTICATED` in an envelope the SDK client accepts, and `stf_a_cw` calling `approve_request` gives `FORBIDDEN` (depends on T030).

### Implementation for User Story 5

- [X] T051 [US5] Audit `src/services/requests.ts` and `src/services/queries.ts`. Every SQL statement on a tenant table must include `nonprofit_id = $caller`. `NOT_FOUND` messages must not depend on whether a record exists elsewhere. No handler may read identity from its arguments. Fix whatever T046–T050 expose in `src/mcp/dispatch.ts` or `src/mcp/schemas.ts`.

**Checkpoint**: all P1 stories (US1, US2, US4, US5) pass.

---

## Phase 7: User Story 3 - Reject a pending request (Priority: P2)

**Goal**: a program manager rejects a pending request with a required reason, rejection is terminal, and funding is unchanged. FR-011 to FR-014, FR-024, FR-041.

**Independent Test**: AS-3.1 to AS-3.4, plus AS-4.5 (a repeated rejection gives `already_applied` and keeps the original reason).

### Tests for User Story 3 ⚠️

- [X] T052 [P] [US3] Write `tests/integration/reject.test.ts`:
  - AS-3.1: rejected, with reason, decider and time stored, and `fund_a1` unchanged.
  - AS-3.2: approving or paying a rejected request gives `INVALID_TRANSITION`.
  - AS-3.3: rejecting an approved request gives `INVALID_TRANSITION`, and committed stays 30,000.
  - AS-3.4: a missing, empty, whitespace-only or 501-character reason gives `VALIDATION_ERROR` naming `reason`.
  - AS-4.5: a repeat with a different reason keeps the original.
  - Assert `snapshot()` and `reconcile()` throughout.

### Implementation for User Story 3

- [X] T053 [US3] In `src/services/requests.ts`, implement `reject(db, caller, { requestId, reason })`, as in plan.md §Reject. Lock only the request row; `rejected` gives `already_applied` and keeps the original `data-model.md assistance_requests.rejection_reason`; `approved` or `paid` gives `INVALID_TRANSITION`. Otherwise set status `rejected` with the decision fields and reason, insert a `rejected` event, and leave every fund untouched.
- [X] T054 [US3] Register `reject_request` in `src/mcp/tools.ts` per contracts/mcp-tools.md §2.7, with `reason` required (the `assistance_requests.rejection_reason` schema from T019), role `program_manager` only.

**Checkpoint**: US3 passes, and the transition-table tests for "rejected" in T029 and T041 now have a real reject path.

---

## Phase 8: User Story 6 - Look up records and funding summaries (Priority: P2)

**Goal**: any role can list participants and funds, list requests with filters, and read summaries, all within its own nonprofit. FR-050 to FR-053, FR-014 history.

**Independent Test**: AS-6.1 to AS-6.4 as each NP-A role.

### Tests for User Story 6 ⚠️

- [X] T055 [P] [US6] Write `tests/integration/reads.test.ts`:
  - AS-6.1: `list_funds` returns only `fund_a1` and `fund_a2`, with balances.
  - AS-6.2: `list_requests` with `status: "pending"` returns only pending `np_a` requests, newest first.
  - AS-6.3: the summary invariants hold.
  - AS-6.4: after approving twice and paying twice, `get_request` returns exactly 3 history entries.
  - `list_participants` returns `par_a1`–`par_a3` only.

### Implementation for User Story 6

- [X] T056 [US6] In `src/services/queries.ts`, implement `listParticipants`, `listFunds` (balances via `fundBalance` from T016) and `listRequests(filters: status?, fundId?, participantId?)`, all scoped by `nonprofit_id`. Order by `submitted_at DESC, id`. A foreign-ID filter returns an empty list.
- [X] T057 [US6] Register `list_participants`, `list_funds` and `list_requests` in `src/mcp/tools.ts` per contracts/mcp-tools.md §2.1, §2.2 and §2.5. In `tests/e2e/stdio.test.ts`, change the discovery assertion to exactly the 9 tool names (depends on T030).

**Checkpoint**: all six user stories pass. `npm test` is green.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: the demo, database backstops, documentation, and an honest record for the submission.

- [X] T058 Implement `scripts/demo.ts`. It uses the SDK `Client` and `StdioClientTransport` and calls `dist/index.js` once per identity. As `stf_a_cw` it lists tools, then calls `list_participants`, `list_funds` and `submit_request` (`par_a1`, `fund_a1`, `rent`, `amountCents: 30000`, `idempotencyKey: "demo-001"`). As `stf_a_pm` it calls `approve_request`. As `stf_a_fin` it calls `record_payment` twice (asserting the same `payment.id`) and then `get_funding_summary`. It prints the quickstart.md §6 lines and exits with a non-zero code on any mismatch (SC-007).
- [X] T059 (cut-first) Write `migrations/002_triggers.sql`, adding the `BEFORE UPDATE` immutability trigger on `data-model.md assistance_requests` (FR-006) and the append-only trigger on `request_events`. Extend `tests/integration/schema-guards.test.ts` so that updating `assistance_requests.amount_cents` and deleting from `request_events` both fail.
- [X] T060 [P] Write `README.md`. Include the purpose, prerequisites and exact commands from quickstart.md; the MCP client configuration; the fixture identities; a warning to launch with `node dist/index.js`, not `npm start`; and links to the spec, plan and contracts.
- [X] T061 [P] Write `docs/traceability.md`, mapping each FR and AS ID to its implementing file or function and its test name, with the **actual** pass or fail result from the last run. Mark anything not covered or not run as such.
- [X] T062 [P] Complete `docs/ai-workflow.md` with three real examples: requirements or spec (the clarify session, or plan conflicts C-1 and C-2 found by reading the SDK source), implementation, and debugging or verification (the T040 negative control). Each example gives the prompt excerpt, the resulting change, the independent evidence, and any correction that actually happened.
- [X] T063 Run every quickstart.md command from a clean checkout (`npm ci` through `npm run demo`) and paste the real outputs into `docs/submission.md`, including any failures.
- [X] T064 Write `docs/submission.md`, covering the actual time spent (as recorded by the user), test results, known limitations, deferred work (for example the cut-first items and pagination), and the competing-approvals explanation with how it was verified. If any behavior changed during implementation, add a row to the spec.md Revision History first and note the reason.
- [X] T065 Final review: run `grep` to confirm there is no `console.log` or `process.stdout.write` in `src/`, and that every query in `src/services/` has a `nonprofit_id` filter. Run `npm run typecheck && npm test` one last time and record the result in `docs/submission.md`.

---

## Dependencies & Execution Order

### Phase dependencies

- **Setup (Phase 1)**: none. T002 depends on T001.
- **Foundational (Phase 2)**: depends on Setup and **blocks every story**. Inside it:
  - T007 comes before T012, which comes before T014.
  - T010 comes before T011.
  - T015 to T019 come before T020, which comes before T021, then T022, then T023.
  - T024 needs T014.
- **US1 (Phase 3)**: needs Phase 2. It is the MVP.
- **US2 (Phase 4)**: needs the US1 `approve` (T033).
- **US4 (Phase 5)**: needs the US1 `submit`, `approve` and `pay` (T032–T034). T043 needs T037.
- **US5 (Phase 6)**: needs Phase 2 and at least one registered tool from US1. Its tests exercise every tool registered at that point.
- **US3 (Phase 7)**: needs Phase 2. Its tests for AS-3.2 and AS-3.3 need US1's `approve` and `pay`.
- **US6 (Phase 8)**: needs Phase 2. AS-6.4 needs US1.
- **Polish (Phase 9)**: T058 needs US1 and US6 (its list calls). The rest need all the stories.

### User story dependencies

US1 is the base workflow. US2, US4 and US3 harden or extend its write paths in `src/services/requests.ts`, so they run one after another on that file. US5 and US6 mostly touch tests and `queries.ts`, so they can overlap with US3 when more than one person or agent is working.

### Within each story

Write the tests first and confirm they fail. Then do services, then tool registration, then the checkpoint.

### Parallel opportunities

- Phase 1: T003, T004, T005 and T006.
- Phase 2: T008, T009, T013, T015, T016, T017 and T018, then T025, T026 and T027.
- Each story's [P] test files (different files): for example US5's T046, T047, T048 and T049 together.
- Phase 9: T060, T061 and T062.

---

## Parallel Example: User Story 5

```bash
Task: "Write tests/integration/validation.test.ts covering AS-5.1 to AS-5.6"
Task: "Write tests/integration/auth.test.ts covering AS-5.7 to AS-5.13"
Task: "Write tests/integration/tenancy.test.ts covering AS-5.14 to AS-5.17"
Task: "Write tests/unit/schemas.test.ts covering input schema strictness and boundaries"
```

## Parallel Example: User Story 1

```bash
Task: "Write tests/integration/workflow.test.ts covering AS-1.1 to AS-1.4"
Task: "Write tests/e2e/stdio.test.ts covering discovery and the full flow over stdio"
```

---

## Implementation Strategy

### MVP first (User Story 1)

1. Phase 1, then Phase 2, then pass the checkpoint gate.
2. Phase 3 (US1). **Stop and validate**: T029 and T030 pass, and the flow works over stdio.

### Incremental delivery (within the time box)

1. US1, the MVP.
2. US2, the overspend guard and concurrency proof (the highest risk).
3. US4, retries and idempotency.
4. US5, security and validation coverage.
5. US3, rejection.
6. US6, lists.
7. Polish: the demo and an honest submission record.

If time runs short, cut in plan.md's order: T038 (stress test), then T059 (triggers), then the `list_requests` filters in T056, then display strings. The P1 stories are never cut. Whatever is cut gets recorded in `docs/submission.md`.

### Delegating to an AI agent

Give the agent one phase, or one checkpoint's worth of tasks, at a time. Each brief contains the task IDs, the requirement and acceptance-scenario IDs, the files it may touch, the plan.md section to follow, and the exact test names that must pass. Review the diff, re-run the gate commands yourself, and record the evidence (plan.md §AI-Assisted Delivery).

---

## Notes

- [P] means different files and no dependency on an incomplete task. Tasks on `src/services/requests.ts` and `src/mcp/tools.ts` are deliberately sequential.
- A task is done only when its tests pass in a real run. Don't mark a task complete because of a planned check.
- Commit after each checkpoint. The project isn't a git repository yet, so run `git init` before T001 if version history is wanted.
