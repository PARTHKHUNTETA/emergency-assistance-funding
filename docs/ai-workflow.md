# AI-Assisted Workflow Evidence

The assignment asks for three short, real examples: one on requirements or specification, one on implementation planning or coding, and one on debugging or verification. Each entry gives the context or prompt, what the AI produced, and the independent evidence used to check it. No mistakes are invented.

**Setup.** All three examples come from one Claude Code session (model Opus 5.5) driving Spec Kit commands: `/speckit-specify`, `/speckit-clarify`, `/speckit-plan`, `/speckit-tasks` and `/speckit-implement`. The user approved each phase before the next one started ("Yes, start US2", and so on). The AI wrote the code and the tests. The checks quoted below are real command output from that session.

---

## Example 1: Specification and planning, checked against the SDK source (spec Rev. 2–3, plan C-1/C-2)

**Context and prompt.** The `/speckit-plan` prompt included this request:

> Verify that the planned MCP SDK and Zod versions support the proposed tool schemas and structured outputs.

Earlier, `/speckit-clarify` had settled four business rules: retries return "already applied", the submission key scope, history entries, and a required rejection reason.

**What the AI suggested.** Instead of relying on memory, it ran `npm pack @modelcontextprotocol/sdk@1.32.2` into a scratch folder and read `dist/esm/server/mcp.js` and `dist/esm/client/index.js`. It found two behaviors that would have broken the spec:

1. **Input validation happens before our code.** `McpServer.registerTool` validates arguments *before* the handler runs, and returns a plain-text error. That would violate FR-035 (role check before validation) and FR-044 (structured error code with field names). A case worker sending malformed `approve_request` arguments would get a validation error instead of FORBIDDEN.
2. **The client validates errors too.** `Client.callTool` checks `structuredContent` against the tool's `outputSchema` *even when `isError` is true* (`if (result.structuredContent) { … validator(…) }`). So a tool with different success and error shapes would make the SDK client throw.

**Resulting change.**

- The plan uses the low-level `Server` with its own `tools/list` and `tools/call` handlers (plan C-1).
- Every tool's output schema is one envelope, `{ok, outcome?, data?, error?}` (plan C-2).
- Planning also found a gap in the spec: a retry with a *different* note or reason wasn't covered (plan C-7). With the user's approval, that became **spec Revision 3** (FR-041).

**Independent evidence.**

- `tests/unit/envelope.test.ts` checks the check order: wrong role plus bad arguments gives FORBIDDEN.
- `tests/e2e/stdio.test.ts` runs the real SDK `Client`, which validates every result, including `UNAUTHENTICATED` and `FORBIDDEN` errors, against the published output schemas. All of those calls pass.

**Corrections.**

- The AI first assumed TypeScript 7.0.2 (the latest on npm). It switched to 5.9.3 after `npm view` showed 7.0.2 had been published one day earlier (research.md R-01).
- After `/speckit-tasks`, the user asked for an explicit payment status enum. It was added as `payment_status ('completed')` and recorded in plan revision 3, with no business-rule change.

---

## Example 2: Implementation, test-first with review against the plan (US1–US5)

**Context and prompt.** For each user story, the AI was given the tasks.md entries. For example, T033 says:

> implement `approve(db, caller, { requestId, note })`, exactly as in plan.md §Approve … lock the fund `FOR UPDATE`, then lock the request `FOR UPDATE`

**What the AI produced.** `src/services/requests.ts`: `approve`, `pay` and `reject` follow the plan's numbered steps, with the lock order fund → request and guarded `UPDATE … WHERE status = …` statements. The tests were written first and seen failing before the code was written. For example, US1's 7 tests failed with "Tool submit_request is not registered", and US3's 10 tests failed the same way.

**Independent evidence and corrections.**

1. **The tests didn't prove concurrency.** The first version of the "concurrent same-key submissions" test (US4) fired 5 calls with `Promise.all` but couldn't show they overlapped. Under review it was rewritten: a blocker holds `LOCK TABLE assistance_requests IN SHARE MODE` until `pg_stat_activity` shows all 5 inserts waiting. It passed 5 runs in a row.
2. **Build layout.** A single `tsconfig.json` would have compiled the server to `dist/src/index.js`, but the quickstart and the MCP client configuration use `dist/index.js`. `tsconfig.build.json` (rootDir `src`) fixed it, and the e2e test spawns `dist/index.js`.
3. **Tenant-scoping negative control** (US5). The validation, auth and tenancy tests passed with no source changes, so the AI checked that they *could* fail. It removed `r.nonprofit_id = $1` from `REQUEST_SELECT` in `src/services/queries.ts` and re-ran `tests/integration/tenancy.test.ts`:

   ```text
   × NP-B program manager cannot approve, reject or read an NP-A request
   × nothing in any NP-B read response mentions NP-A data
   Tests  2 failed | 7 passed (9)
   ```

   The file was restored from backup, and `diff` showed it identical. An approval of the foreign request still returned NOT_FOUND during the mutation, because `approve` has its own scoped lookup. That is defence in depth.
4. **Audit (T051).** A scan of every SQL string in `src/services` and `src/auth` checked for a `nonprofit_id` filter. It flagged three statements. All three turned out to be scoped: the scanner had stopped at a `'approved'` quote inside the SQL, and the third was the nonprofit's own row, looked up by the caller's ID. No code changes were needed.

---

## Example 3: Verification of competing approvals (tasks.md T040)

**Context and prompt.** The user asked Claude Code (Opus 5.5) to implement User Story 2 ("Yes, start US2"). tasks.md T040 says:

> Run the negative control: temporarily remove `FOR UPDATE` and the conditional `WHERE` from `approve`, confirm T037 fails, then revert.

**What the AI did.**

1. Wrote `tests/integration/concurrency.test.ts` (T037). The test does the following:
   - A third connection holds `SELECT … FROM funds WHERE id='fund_a2' FOR UPDATE`.
   - Two `approve_request` calls for $300 each against the $500 fund start on separate pooled connections. Their backend PIDs are captured by a test-only `onBegin` hook in `src/db/tx.ts`.
   - The test polls `pg_stat_activity` and `pg_blocking_pids()` until both approvals are waiting on a lock behind the blocker. That proves they contend for the same fund row.
   - The blocker commits.
   - The test asserts exactly one `applied` and one `INSUFFICIENT_FUNDS`, request statuses {approved, pending}, `fund_a2` at 50,000 / 30,000 / 0 / 20,000 cents, and one `approved` history event.
2. The test passed against the existing implementation from US1. It passed 5 times in a row (`vitest --repeats 4`), along with the SC-002 stress case: 20 concurrent 3,000-cent approvals against 50,000 cents, giving exactly 16 approved and 4 `INSUFFICIENT_FUNDS`.
3. A test that has only ever passed proves little, so the AI ran the negative control. It backed up `src/services/requests.ts` and made two edits:
   - `lockFund`: removed `FOR UPDATE` from `SELECT … FROM funds WHERE id = $1 AND nonprofit_id = $2`
   - `approve`, step 5: removed `AND allocation_cents - committed_cents - paid_cents >= $3` from the reservation `UPDATE`

**Independent evidence** (the real output of the mutated run):

```text
× AS-2.1 two simultaneous $300 approvals against $500: exactly one wins
AssertionError: expected [ 'INTERNAL_ERROR', 'applied' ] to deeply equal [ 'INSUFFICIENT_FUNDS', 'applied' ]
Tests  1 failed | 1 skipped (2)
```

- **The test detects the race.** Without the application-level lock and guard, both transactions tried to reserve $300.
- **The database guard still held.** The second reservation violated the `funds_no_overspend` CHECK constraint, so that transaction rolled back, and the caller got `INTERNAL_ERROR` instead of a business result. `reconcile()` in `afterEach` confirmed the fund totals still matched the requests. No money was overspent, but the user-facing outcome was wrong. This is why the application-level guard and the database constraint are both kept (plan.md §Transactions).
- **The original file was restored** from the backup, and `diff` showed it identical to the pre-mutation version. The full suite was re-run afterwards (see `docs/submission.md` once written).

**Corrections.** None were needed to the production code. One test-design change was made before the first run: the AI removed a draft funding test that called `reject_request`, a US3 tool not yet registered, inside a `.catch()`. That test would have passed without checking anything.
