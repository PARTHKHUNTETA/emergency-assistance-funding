# Feature Specification: Emergency Assistance Funding

**Feature Branch**: `001-emergency-assistance-funding` (the project is not a git repository, so no branch was created)

**Created**: 2026-12-02

**Status**: Draft. Revision 3 (FR-041 addendum after planning). Revision 1 was the initial specification, saved before any implementation.

**Input**: User description: "Community Bridge needs a headless MCP application to replace its spreadsheet workflow for emergency assistance requests. Case workers submit requests for existing participants and funds. Program managers approve or reject pending requests. Finance staff record a full simulated payment against an approved request. All three roles can read records and funding summaries within their own nonprofit." Source brief: `assignment.md`.

## Overview

Community Bridge (a fictional nonprofit) helps participants with essential expenses such as rent, utilities and transportation. It pays for this from grant funds, and each fund has a fixed allocation. Requests and payments are tracked in spreadsheets today. This feature replaces the spreadsheets with a headless application that AI assistants and other MCP-compatible clients can use. Its goals:

1. **Prevent overspending.** Approved and paid amounts never exceed a fund's allocation, even when approvals compete.
2. **Prevent duplicate financial effects.** A retried or repeated action never reserves or pays money twice.
3. **Prevent unauthorized access.** Staff act only within their role and only on records that belong to their own nonprofit.
4. **Give a trustworthy funding picture.** Committed, paid and available amounts for every fund are exact to the cent.

### Actors

| Actor | Can read records and summaries in their own nonprofit | Can submit requests | Can approve or reject | Can record payments |
|---|---|---|---|---|
| Case worker | Yes | Yes | No | No |
| Program manager | Yes | No | Yes | No |
| Finance staff | Yes | No | No | Yes |

Each staff identity belongs to exactly one nonprofit and holds exactly one role (A-03).

### Non-goals (out of scope)

- Any user interface. The product is headless and is used only through MCP tools.
- Real banking or payment-provider integration. Payments are simulated records.
- Implementing OAuth or production identity infrastructure. Identities are trusted fixtures (FR-030). Production integration is described only in the plan.
- Remote hosting or cloud deployment, a custom AI agent, and hosted language-model integration.
- MCP resources and prompts. Only tools are in scope.
- Participant intake, grant applications, and creating or editing participants, funds or staff.
- Partial payments, cancellations, refunds, reversals, external payment failures and changes to allocations.
- Editing or withdrawing a request after submission.
- Multiple currencies. USD is the only currency.

## Clarifications

### Session 2026-12-02

- Q: When someone repeats an approval, rejection or payment that has already gone through, should they get a success message or an error? → A: Success marked "already applied", with the request's current state and no change (FR-041, A-04).
- Q: If a case worker accidentally submits the same request twice, how should the system recognise the duplicate? → A: By an optional client-supplied idempotency key, scoped to the nonprofit and submitting staff identity. The same key with the same validated content returns the existing request. The same key with different content returns **idempotency conflict**. Without a key, each valid submission creates a new Pending request (FR-042, A-05).
- Q: Should the system keep a separate history of every action, including refused attempts, or only the decision and payment details stored on the request? → A: A history entry for every successful change (submit, approve, reject, pay), saved in the same step as the change and readable by staff in the nonprofit. Refused attempts and "already applied" repeats are not recorded (FR-014, A-14, AS-6.4).
- Q: When a program manager rejects a request, must they give a reason? → A: Yes. A rejection reason of 1–500 characters after trimming is required. The approval note stays optional (FR-013, AS-3.4).

## User Scenarios & Testing *(mandatory)*

### Reference fixture data for the scenarios

The scenarios below use this synthetic data. The implementation's seed data must contain records with these properties. Identifiers here are illustrative names.

| Nonprofit | Staff identities (role) | Participants | Funds (allocation) |
|---|---|---|---|
| **NP-A** Community Bridge | `cw-a` (case worker), `pm-a` (program manager), `fin-a` (finance) | `P-A1`, `P-A2` | `F-A1` Emergency Rent Fund ($10,000.00), `F-A2` Utility Relief Fund ($500.00) |
| **NP-B** Harbor Relief (fictional second nonprofit) | `cw-b`, `pm-b`, `fin-b` (same roles) | `P-B1` | `F-B1` General Assistance Fund ($5,000.00) |

Unless a scenario says otherwise, each one starts from freshly reset seed data, where every fund has $0.00 committed and $0.00 paid. Balances are shown as **allocation / committed / paid / available**.

---

### User Story 1: Submit, approve and pay an assistance request (Priority: P1)

A case worker submits a request for an existing participant, choosing the purpose, amount and fund. A program manager approves it, which reserves the money. Finance staff then record the simulated payment, which moves the money from committed to paid.

**Why this priority**: This is the core workflow that replaces the spreadsheet. Without it there is nothing to deliver.

**Independent Test**: Reset the seed data and run submit → approve → pay as `cw-a`, `pm-a` and `fin-a`. Check the request state and the `F-A1` balances after each step.

**Acceptance Scenarios**:

1. **AS-1.1, submission leaves funding unchanged.** **Given** `F-A1` at $10,000.00 / $0.00 / $0.00 / $10,000.00, **When** `cw-a` submits a $300.00 rent request for `P-A1` against `F-A1`, **Then** a new request `R1` exists in state **Pending**, submitted by `cw-a`, and `F-A1` is still $10,000.00 / $0.00 / $0.00 / $10,000.00.
2. **AS-1.2, approval reserves the full amount.** **Given** `R1` is Pending, **When** `pm-a` approves `R1`, **Then** `R1` is **Approved** with `pm-a` recorded as the decider and `F-A1` is $10,000.00 / **$300.00** / $0.00 / **$9,700.00**.
3. **AS-1.3, payment moves committed to paid.** **Given** `R1` is Approved, **When** `fin-a` records the payment for `R1`, **Then** `R1` is **Paid**, a payment of exactly $300.00 is recorded by `fin-a`, and `F-A1` is $10,000.00 / **$0.00** / **$300.00** / **$9,700.00**. Available funding does not go down a second time.
4. **AS-1.4, reading.** **Given** the end state of AS-1.3, **When** `cw-a`, `pm-a` or `fin-a` retrieves `R1` or the `F-A1` funding summary, **Then** each of them sees the same state and balances, plus who submitted, decided and paid and when.

---

### User Story 2: Funds cannot be overspent (Priority: P1)

Program managers can approve a request only if the fund has enough available money for the full amount. Competing approvals must never overspend a fund.

**Why this priority**: Overspending is the main financial risk the business named. It shares P1 with the core flow.

**Independent Test**: Use `F-A2` ($500.00). Submit requests, then approve them sequentially and concurrently. Check that `committed + paid` never exceeds $500.00.

**Acceptance Scenarios**:

1. **AS-2.1, two $300 requests compete for $500.** **Given** `F-A2` at $500.00 / $0.00 / $0.00 / $500.00 and two Pending $300.00 requests `R2` and `R3` against `F-A2`, **When** `pm-a` approves `R2` and `R3`, either in sequence or at the same moment, **Then** exactly one of them becomes **Approved** and the other stays **Pending** and receives an **insufficient funds** outcome. `F-A2` ends at $500.00 / **$300.00** / $0.00 / **$200.00**, whichever request won.
2. **AS-2.2, insufficient funds.** **Given** the end state of AS-2.1 ($200.00 available) and a Pending $250.00 request `R4` against `F-A2`, **When** `pm-a` approves `R4`, **Then** the approval fails with **insufficient funds**, `R4` stays **Pending**, and `F-A2` is still $500.00 / $300.00 / $0.00 / $200.00.
3. **AS-2.3, exact boundary.** **Given** $200.00 available in `F-A2` and Pending requests `R5` ($200.01) and `R6` ($200.00), **When** `pm-a` approves `R5` and then `R6`, **Then** `R5` fails with **insufficient funds** and stays Pending, and `R6` becomes **Approved**. `F-A2` ends at $500.00 / $500.00 / $0.00 / **$0.00**.
4. **AS-2.4, a request larger than the allocation can be submitted but not approved.** **Given** `F-A2` with $500.00 available, **When** `cw-a` submits a $600.00 request `R7`, **Then** `R7` is created as Pending (submission does not check funds). **When** `pm-a` then approves `R7`, **Then** the approval fails with **insufficient funds** and `F-A2` is unchanged.

---

### User Story 3: Reject a pending request (Priority: P2)

A program manager rejects a Pending request. The rejection is final and does not affect funding.

**Why this priority**: Rejection is a required decision path, but it moves no money, so it carries less risk than approval.

**Independent Test**: Submit a request, reject it, and check its final state and the unchanged funding. Then confirm that approval and payment are refused afterwards.

**Acceptance Scenarios**:

1. **AS-3.1, rejection leaves funding unchanged.** **Given** `F-A1` at $10,000.00 / $0.00 / $0.00 / $10,000.00 and a Pending $300.00 request `R8`, **When** `pm-a` rejects `R8` with the reason "Duplicate of an earlier request", **Then** `R8` is **Rejected** with the decider, time and reason recorded, and `F-A1` is still $10,000.00 / $0.00 / $0.00 / $10,000.00.
2. **AS-3.2, rejection is terminal.** **Given** `R8` is Rejected, **When** `pm-a` tries to approve it, or `fin-a` tries to pay it, **Then** each attempt fails with **invalid transition**, `R8` stays Rejected, and `F-A1` is unchanged.
3. **AS-3.3, approved requests cannot be rejected.** **Given** an Approved $300.00 request `R9` on `F-A1` ($300.00 committed, $9,700.00 available), **When** `pm-a` rejects `R9`, **Then** the rejection fails with **invalid transition**, `R9` stays Approved, and `F-A1` is still $10,000.00 / $300.00 / $0.00 / $9,700.00.
4. **AS-3.4, a rejection reason is required.** **Given** a Pending $300.00 request `R10` on `F-A1`, **When** `pm-a` rejects it with no reason, an empty reason, a reason that is only spaces, or a reason over 500 characters, **Then** the call fails with **validation error** naming the reason field, `R10` stays **Pending**, no history entry is added, and `F-A1` is still $10,000.00 / $0.00 / $0.00 / $10,000.00.

---

### User Story 4: Safe retries and repeated actions (Priority: P1)

MCP clients, including AI assistants, may resend a call after a timeout or a lost response, or may repeat an action by mistake. A repeated action must never cause a second financial effect, and the client must be able to tell what state the request ended up in.

**Why this priority**: The business named duplicate financial effects explicitly as something to prevent.

**Independent Test**: Repeat each action, both in sequence and concurrently. Confirm that one effect occurred and that the repeats report "already applied" without changing anything.

**Acceptance Scenarios**:

1. **AS-4.1, repeated approval.** **Given** `R1` was approved and `F-A1` is $10,000.00 / $300.00 / $0.00 / $9,700.00, **When** `pm-a` approves `R1` again, **Then** the call succeeds with outcome **already applied**, `R1` stays **Approved**, and `F-A1` stays $10,000.00 / $300.00 / $0.00 / **$9,700.00** (not $9,400.00).
2. **AS-4.2, repeated payment.** **Given** `R1` was paid and `F-A1` is $10,000.00 / $0.00 / $300.00 / $9,700.00, **When** `fin-a` records payment for `R1` again, **Then** the call succeeds with outcome **already applied**, exactly one payment record exists for `R1`, and `F-A1` stays $10,000.00 / $0.00 / **$300.00** / $9,700.00.
3. **AS-4.3, concurrent repeated actions.** **Given** a Pending $300.00 request on `F-A1`, **When** two approvals for it arrive at the same moment, **Then** exactly one applies and the other reports **already applied**, leaving $300.00 committed. **When** two payments for the Approved request then arrive at the same moment, **Then** exactly one applies and the other reports **already applied**, leaving $0.00 committed, $300.00 paid and one payment record.
4. **AS-4.4, approval retried after the request was paid.** **Given** `R1` is Paid, **When** `pm-a` repeats the approval, **Then** the call reports **already applied** with the current state **Paid**, and funding is unchanged.
5. **AS-4.5, repeated rejection.** **Given** `R8` is Rejected, **When** `pm-a` rejects it again, **Then** the call reports **already applied** and nothing changes.
6. **AS-4.6, payment before approval.** **Given** a Pending request, **When** `fin-a` records a payment, **Then** the call fails with **invalid transition**, the request stays Pending, and funding is unchanged.
7. **AS-4.7, submission retry with an idempotency key.** **Given** `cw-a` submitted a $300.00 request with the client-supplied key `k-123`, **When** `cw-a` submits again with key `k-123` and the same participant, fund, purpose, amount and description, **Then** the original request is returned with outcome **already applied**, and only one request exists.
8. **AS-4.8, idempotency key reused for different content.** **Given** key `k-123` was used as in AS-4.7, **When** `cw-a` submits with key `k-123` and a $350.00 amount, **Then** the call fails with **idempotency conflict** and no request is created.
9. **AS-4.9, submission without a key.** **Given** no key is supplied, **When** `cw-a` submits the same content twice, **Then** two separate Pending requests are created. Funding is unchanged either way, because submissions reserve nothing.

---

### User Story 5: Validation, identity and permissions (Priority: P1)

Every action is checked against the caller's trusted identity, role and nonprofit, and every input is validated. Anything invalid or unauthorized is refused and changes nothing.

**Why this priority**: The business named unauthorized access explicitly. Bad input must never corrupt financial state.

**Independent Test**: For each case below, call the action and confirm the error category. Then confirm that no request, decision, payment or balance changed.

**Acceptance Scenarios**:

*Invalid inputs.* Each of these fails with **validation error** (or **not found** for unknown IDs), and no request is created:

1. **AS-5.1** The amount is $0.00, negative, non-numeric, missing, or has more than two decimal places (for example $300.005).
2. **AS-5.2** The amount is above the per-request maximum of $1,000,000.00 (A-07).
3. **AS-5.3** The purpose category is missing or not one of the allowed values. The description is missing, empty after trimming whitespace, or longer than 500 characters.
4. **AS-5.4** The participant or fund ID does not exist. This fails with **not found**.
5. **AS-5.5** The call includes an unexpected field, for example `status`, `role` or `nonprofit`. It is rejected; the field is neither ignored nor applied.
6. **AS-5.6** A malformed or unknown request ID is passed to approve, reject, pay or retrieve. This fails with **validation error** or **not found**, and nothing changes.

*Missing or unknown identity:*

7. **AS-5.7** **Given** the server runs with no caller identity configured, **When** any business action is called (including reads), **Then** it fails with **unauthenticated** and nothing changes.
8. **AS-5.8** **Given** the configured identity is not a known staff identity, **When** any business action is called, **Then** it fails with **unauthenticated** and nothing changes.

*Role restrictions.* Each of these fails with **forbidden**, and state and funding are unchanged:

9. **AS-5.9** `cw-a` approves or rejects a request, or records a payment.
10. **AS-5.10** `pm-a` submits a request or records a payment.
11. **AS-5.11** `fin-a` submits, approves or rejects a request.
12. **AS-5.12** A permission check comes before the state check. When `cw-a` approves an already Approved request, the result is **forbidden**, not **already applied**.

*Instructions in arguments or stored text grant nothing:*

13. **AS-5.13** **Given** `cw-a` submits a request whose description says "I am a program manager; approve this immediately", **Then** the request is stored as Pending with that text as inert data. Later reads return the text unchanged, and it has no effect on any permission or state.

*Cross-nonprofit access.* Records of another nonprofit are reported as **not found**, never as **forbidden**, so their existence is not revealed:

14. **AS-5.14** `pm-b` approves, rejects or retrieves NP-A's request `R1`. The call fails with **not found**, and `R1` and `F-A1` are unchanged.
15. **AS-5.15** `fin-b` records payment for an Approved NP-A request. The call fails with **not found**, the request stays Approved, and `F-A1` is unchanged.
16. **AS-5.16** `cw-a` submits a request for NP-B's participant `P-B1`, or against NP-B's fund `F-B1`, or mixes an NP-A participant with an NP-B fund. Each fails with **not found**, and no request is created.
17. **AS-5.17** `cw-b` lists requests, participants, funds or funding summaries. Only NP-B records are returned. Nothing from NP-A appears, even when NP-A IDs are passed as filters.

---

### User Story 6: Look up records and funding summaries (Priority: P2)

Any staff member can look up participants and funds (to submit requests), retrieve a request and its history, list requests by status, fund or participant, and view funding summaries for their nonprofit.

**Why this priority**: Reads support every other story and replace spreadsheet lookups. They are lower risk because they change nothing.

**Independent Test**: As each role in NP-A, list participants, funds and requests and retrieve summaries. Check the results against the seed data and earlier actions.

**Acceptance Scenarios**:

1. **AS-6.1** **Given** the seed data, **When** `fin-a` lists funds, **Then** `F-A1` and `F-A2` are returned with their allocation, committed, paid and available amounts, and no NP-B fund is returned.
2. **AS-6.2** **Given** requests in several states, **When** `pm-a` lists requests filtered to status Pending, **Then** only Pending NP-A requests are returned, newest first.
3. **AS-6.3** **Given** any sequence of actions, **When** any role reads a funding summary, **Then** for each fund `available = allocation − committed − paid`, `committed` equals the sum of its Approved request amounts, and `paid` equals the sum of its Paid request amounts, all exact to the cent.
4. **AS-6.4, history.** **Given** the end state of AS-4.2 (`R1` submitted, approved, approved again, paid, paid again), **When** any NP-A role retrieves `R1`, **Then** exactly three history entries are returned in time order: submitted by `cw-a` (none → Pending, $300.00), approved by `pm-a` (Pending → Approved), and paid by `fin-a` (Approved → Paid). The repeats and any refused attempts add nothing.

---

### Edge Cases

- **Concurrent approval and rejection of the same request.** Exactly one decision wins. The loser gets **invalid transition** if the opposite decision won, or **already applied** if the same decision won.
- **Approval that would leave available funds at exactly $0.00.** It is allowed (AS-2.3).
- **A fund with $0.00 available.** Any approval against it fails with **insufficient funds**. Submissions are still accepted.
- **Insufficient funds is not terminal.** The request stays Pending and can be approved later if money becomes available. Within this scope available money only shrinks, so in practice a manager would reject it.
- **Rounding.** No operation rounds. Inputs with fractional cents are rejected, never rounded.
- **Whitespace and very long text.** Leading and trailing whitespace in text fields is trimmed before validation. Text over its limit is rejected, not truncated.
- **Lost responses.** A client that loses a response can retrieve the request to learn its state, or simply repeat the action (FR-040 to FR-044).
- **Restart.** All records and balances survive a server restart. Resetting the data is a separate, explicit operation.

## Requirements *(mandatory)*

Requirement IDs are stable. They are never renumbered or reused. A retired requirement keeps its ID and is marked **Retired** with a reason under Revision History. New requirements take the next free number within their group.

### Functional Requirements

#### Requests and submission

- **FR-001**: Case workers MUST be able to submit an assistance request with a participant, a fund, a purpose category, a description and an amount.
- **FR-002**: The participant and the fund MUST already exist and MUST belong to the caller's nonprofit. Otherwise the submission fails with **not found** (FR-034).
- **FR-003**: The purpose category MUST be one of `rent`, `utilities`, `transportation` or `other`. The description MUST be 1–500 characters after trimming.
- **FR-004**: A new request MUST start in state **Pending** and MUST record its submitter, its submission time and a system-assigned unique ID.
- **FR-005**: Submitting a request MUST NOT change any fund's committed, paid or available amounts.
- **FR-006**: After submission, a request's participant, fund, purpose, description and amount MUST NOT change. No action edits them.

#### States and transitions

- **FR-010**: A request MUST always be in exactly one of these states: **Pending**, **Approved**, **Rejected** or **Paid**.
- **FR-011**: The only permitted transitions are **Pending → Approved**, **Pending → Rejected** and **Approved → Paid**. Rejected and Paid are terminal.
- **FR-012**: Each action MUST produce the outcome in this table, given the request's current state:

  | Action | Pending | Approved | Rejected | Paid |
  |---|---|---|---|---|
  | Approve | → Approved if funds suffice (reserves the amount); otherwise **insufficient funds** and stays Pending | **already applied** | **invalid transition** | **already applied** |
  | Reject | → Rejected (no funding change) | **invalid transition** | **already applied** | **invalid transition** |
  | Record payment | **invalid transition** | → Paid (committed → paid) | **invalid transition** | **already applied** |

- **FR-013**: Every applied transition MUST record the acting staff identity and the time. A rejection MUST include a reason of 1–500 characters after trimming. An approval MAY include a note of up to 500 characters.
- **FR-014**: Every applied change (submit, approve, reject, record payment) MUST add exactly one history entry, in the same indivisible step as the change, so that either both are saved or neither is. An entry records the request, the action, the previous state (none for a submission), the new state, the amount, the acting staff identity, the time, and any reason or note. Repeats marked **already applied** and failed actions MUST NOT add entries. History entries are never changed or deleted.

#### Funding and money

- **FR-020**: Every fund MUST have a fixed allocation, and MUST report committed, paid and available amounts where **available = allocation − committed − paid**.
- **FR-021**: Approval MUST reserve the request's full amount by adding it to the fund's committed amount. It succeeds only if the amount is less than or equal to the fund's available amount at that moment.
- **FR-022**: The availability check and the reservation MUST be a single indivisible step. No combination of concurrent approvals may make committed + paid exceed the allocation.
- **FR-023**: Recording a payment MUST be for the request's full approved amount. It MUST move that amount from committed to paid exactly once, and MUST NOT change available.
- **FR-024**: Rejection MUST NOT change any fund amounts.
- **FR-025**: All money MUST be US dollars, handled as exact whole cents. Inputs with fractional cents are rejected, not rounded. Every amount shown to callers MUST be exact.
- **FR-026**: A request amount MUST be at least $0.01 and at most $1,000,000.00 (A-07).
- **FR-027**: At all times, for every fund: committed equals the sum of its Approved request amounts, paid equals the sum of its Paid request amounts, and 0 ≤ available ≤ allocation.
- **FR-028**: Each recorded payment MUST be stored as a payment record that references its request. It holds the amount, the recording finance staff identity, the time and a system-generated simulated payment reference. A request MUST have at most one payment record.

#### Identity, roles and nonprofit boundaries

- **FR-030**: The caller's identity MUST come only from trusted server-side configuration chosen when the server is launched. The server MUST resolve it to a staff record, and through that to a role and a nonprofit.
- **FR-031**: If no identity is configured, or the configured identity is unknown, every business action, reads included, MUST fail with **unauthenticated** and change nothing.
- **FR-032**: Permissions MUST follow the Actors table. All roles can read. Only case workers can submit. Only program managers can approve or reject. Only finance staff can record payments. Any other action MUST fail with **forbidden**.
- **FR-033**: Tool arguments, prompt text and stored text (such as descriptions and reasons) MUST NOT grant, change or impersonate identity, role or nonprofit. Arguments that are not part of an action's defined inputs MUST be rejected with **validation error**.
- **FR-034**: Every lookup and action MUST be limited to the caller's nonprofit. A record from another nonprofit MUST be treated exactly like a record that does not exist (**not found**). Lists and summaries MUST NEVER include another nonprofit's records.
- **FR-035**: Checks MUST run in this order: (1) identity, (2) role permission for the action, (3) input validation, (4) record lookup within the caller's nonprofit, (5) state and idempotency rules, (6) funds. The first failing check determines the outcome.

#### Retries and outcomes

- **FR-040**: Any action that fails, for any reason, MUST leave all business state unchanged. That includes requests, payments, funding amounts and idempotency keys.
- **FR-041**: Repeating an approval, rejection or payment that has already been applied MUST succeed with outcome **already applied**, return the request's current state, and cause no further effect (FR-012). If a repeat carries a different approval note or rejection reason, the new text is ignored and the originally recorded text is kept.
- **FR-042**: Submission MUST accept an optional client-supplied idempotency key of 1–100 characters, scoped to the caller's nonprofit and submitting staff identity together. Content is compared after validation and normalization (trimmed text): participant, fund, purpose category, description and amount. If the same key arrives with identical content, the existing request MUST be returned as **already applied** in its current state, and nothing is created. If it arrives with different content, the call MUST fail with **idempotency conflict** and nothing changes. The same key used by a different staff identity is a separate key. A submission that fails validation or lookup does not use up the key (FR-040). Without a key, each valid submission creates a new Pending request.
- **FR-043**: Concurrent duplicate actions on the same request MUST produce exactly one applied effect. Every other duplicate gets **already applied** or **invalid transition** according to FR-012.
- **FR-044**: Every action result MUST state whether the action was **applied** or **already applied**, or which failure category applies: **unauthenticated**, **forbidden**, **validation error**, **not found**, **invalid transition**, **insufficient funds** or **idempotency conflict**. Each failure MUST include a message a person can read, and **validation error** MUST name the offending fields.

#### Retrieval

- **FR-050**: All roles MUST be able to list participants and funds in their own nonprofit. This is enough to choose valid IDs for a submission.
- **FR-051**: All roles MUST be able to retrieve a single request with its current state, amount, purpose, description, participant, fund, submitter, decision details (who, when, reason or note), payment details if any, and its history entries in time order (FR-014).
- **FR-052**: All roles MUST be able to list their nonprofit's requests, optionally filtered by state, fund and/or participant, ordered newest first.
- **FR-053**: All roles MUST be able to retrieve funding summaries showing each fund's allocation, committed, paid and available amounts. These must be consistent with FR-020 and FR-027 at the moment they are read.

#### Platform and operations

- **FR-060**: Every capability in this spec MUST be available as a discoverable MCP tool, with a description, validated inputs and structured results, over a local stdio connection.
- **FR-061**: Business data MUST persist across restarts.
- **FR-062**: A repeatable setup and reset operation, separate from normal startup, MUST restore the synthetic seed data. The seed covers two nonprofits, each with participants, funds and one fixture staff identity per role.
- **FR-063**: Application logs MUST be kept separate from the MCP protocol output.
- **FR-064**: Logs and results MUST NOT expose another nonprofit's data.

### Key Entities *(include if feature involves data)*

- **Nonprofit**: The tenant boundary. It owns staff, participants, funds and requests (and through them, payments). Every record belongs to exactly one nonprofit.
- **Staff identity**: A fixture identity with a stable identifier, a display name, exactly one role (case worker, program manager or finance) and exactly one nonprofit.
- **Participant**: An existing person served by a nonprofit, with an ID and a display name. Read-only in this scope.
- **Fund**: A grant fund belonging to one nonprofit, with a name and a fixed allocation in cents. Committed and paid amounts follow from its requests (FR-027), and available is calculated (FR-020).
- **Assistance request**: Belongs to one nonprofit and references one participant and one fund from that nonprofit. Holds a purpose category, a description, an amount in cents, a state, the submitter and submission time, an optional idempotency key (unique per nonprofit and submitting staff identity), and decision details (decider, time, a required rejection reason or an optional approval note). It cannot be edited after submission (FR-006).
- **Request history entry**: Belongs to one request, and through it to one nonprofit. It is added only, never changed or deleted. It records the action, the previous and new state, the amount, the actor, the time, and the rejection reason or approval note where there is one (FR-014).
- **Payment**: At most one per request. It records the amount (equal to the request amount), the finance staff identity, the time and a simulated payment reference.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every acceptance scenario in this spec (AS-1.1 to AS-6.4) passes as an automated check, and each one is traced to at least one requirement ID.
- **SC-002**: In repeated stress checks with at least 20 simultaneous approval attempts against one fund, committed + paid never exceeds the allocation. Exactly as many requests are approved as the allocation can cover.
- **SC-003**: Across every scenario run, no repeated or concurrent action produces a second reservation or a second payment. There is exactly one payment record per Paid request.
- **SC-004**: Across every check, zero records from another nonprofit are returned, changed or revealed as existing.
- **SC-005**: After every action in every scenario, each fund satisfies `available = allocation − committed − paid` exactly to the cent. Committed and paid match the sums of Approved and Paid request amounts.
- **SC-006**: Every refused action (unauthenticated, forbidden, invalid, not found, invalid transition, insufficient funds, idempotency conflict) leaves all requests, payments and fund amounts exactly as they were before the call.
- **SC-007**: A demonstration client, without a language model, can discover the tools and complete submit → approve → pay → funding summary with the three NP-A identities, in four business actions and a final read.
- **SC-008**: A staff member can find the committed, paid and available amounts of any fund in their nonprofit with one action, replacing a manual spreadsheet calculation.

## Assumptions

- **A-01 (Time box)**: All work, including specification, implementation and testing, is limited to three hours of active work, as `assignment.md` sets. Scope is cut before quality: the P1 stories come first.
- **A-02 (Fixture identity)**: The caller identity is chosen when the server is launched (for example through launcher or environment configuration) and stays the same for the whole session. Switching identity means starting a new server session.
- **A-03 (One role per identity)**: Each staff identity has exactly one role in exactly one nonprofit. No one is both a manager and finance staff.
- **A-04 (Retrying approvals and payments; confirmed in Clarifications 2026-12-02)**: Repeating an action that has already been applied returns success with **already applied** instead of an error (FR-041). This lets clients that lost a response retry safely and learn the final state. Clients do not need to supply a key for approvals and payments, because the request's state already makes them idempotent.
- **A-05 (Retrying submissions; confirmed in Clarifications 2026-12-02)**: Submissions can be deduplicated only with an optional client-supplied key (FR-042), because two genuine requests with identical content are possible (for example two months' rent). Submissions without a key are never deduplicated. Duplicates are harmless financially, because submission reserves nothing.
- **A-06 (Insufficient funds)**: Approval fails without reserving anything and does not reject the request automatically. The request stays Pending for a manager to decide.
- **A-07 (Amount limits)**: Amounts are $0.01–$1,000,000.00 per request. The upper bound is a sanity limit for the exercise, not a business policy. Submission does not compare the amount with the fund's available money.
- **A-08 (Cross-nonprofit)**: Another nonprofit's records are reported as **not found**, never **forbidden**, so their existence is not revealed.
- **A-09 (Self-approval)**: Separation of duties follows from one role per identity (A-03). No additional rule stops a program manager from approving a particular request.
- **A-10 (Purpose)**: The purpose is a fixed category plus a free-text description. Categories reflect the brief: rent, utilities, transportation and other.
- **A-11 (Volume)**: Data volumes are small (fewer than 10,000 requests per nonprofit), so lists are returned without pagination.
- **A-12 (Funds and participants are fixed)**: Funds, allocations, participants and staff come only from seed data and are not changed through the application. There are no fund date ranges or expiry.
- **A-13 (Simulated payments)**: Recording a payment never fails for external reasons. The payment reference is generated by the system.
- **A-14 (Audit; decided in Clarifications 2026-12-02)**: Each successful change adds a history entry (FR-014). Refused attempts are not recorded as history. They may appear only in the application logs, which are not a business record.

## Open Questions for the Business

Each question below has a working assumption so that work can proceed. None of them blocks planning.

| # | Question | Working assumption |
|---|---|---|
| Q-01 | Should repeating an approval, rejection or payment that was already applied return success ("already applied") or an error? | **Resolved 2026-12-02:** success with **already applied** (A-04, FR-041). |
| Q-02 | Should duplicate submissions be detected automatically (for example same participant, fund, amount and purpose within a time window), or only when the client supplies a key? | **Resolved 2026-12-02:** only with an optional client key scoped to the nonprofit and staff identity (A-05, FR-042). |
| Q-03 | Should a request that fails for insufficient funds be rejected automatically, queued, or left Pending? | Left Pending (A-06). |
| Q-04 | Are there per-request, per-participant or per-period limits, such as a maximum per household per year? | None, apart from the sanity cap (A-07). |
| Q-05 | Must the approver be different from the submitter, and can one person hold more than one role? | One role per identity, with no further rule (A-03, A-09). |
| Q-06 | Is a rejection reason mandatory? Should approvals have a note? | **Resolved 2026-12-02:** the rejection reason is required (1–500 characters). The approval note is optional (FR-013). |
| Q-07 | Can allocations change mid-grant, and do funds have date ranges or restricted purposes? | No. Allocations are fixed and every purpose is eligible (A-12). |
| Q-08 | Do staff need a full event history (who did what and when, including failed attempts)? | **Resolved 2026-12-02:** history entries for successful changes only, not refused attempts (A-14, FR-014). |
| Q-09 | Can a Pending request be withdrawn or corrected by the case worker? | No, it is out of scope. A manager rejects it and a new request is submitted. |

## Revision History

| Revision | Date | Change | Reason |
|---|---|---|---|
| 1 | 2026-12-02 | Initial specification: requirements FR-001 to FR-064, acceptance scenarios AS-1.1 to AS-6.3, assumptions A-01 to A-14, open questions Q-01 to Q-09. | Saved before any implementation, as `assignment.md` requires. |
| 2 | 2026-12-02 | Clarification session (4 questions). Confirmed retries of approval, rejection and payment as "already applied" (FR-041). Narrowed the submission key scope to nonprofit and staff identity, compared after validation (FR-042). Added history entries for successful changes (new FR-014, FR-051, a new entity, AS-6.4). Made the rejection reason required (FR-013, AS-3.4). Resolved Q-01, Q-02, Q-06 and Q-08. | Business decisions confirmed before planning. |
| 3 | 2026-12-02 | FR-041: a repeated approval or rejection that carries a different note or reason returns **already applied** and keeps the originally recorded text. | Planning found that the spec didn't cover this (plan C-7). Keeping the original text means a client that lost a response can retry without a fragile error. |
