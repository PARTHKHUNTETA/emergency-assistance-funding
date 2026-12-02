# MCP Tool Contracts: Emergency Assistance Funding

**Feature**: [../spec.md](../spec.md) (Revision 3) | **Data model**: [../data-model.md](../data-model.md) | **Research**: [../research.md](../research.md)

**Transport**: stdio (`@modelcontextprotocol/sdk@1.32.2`, low-level `Server`, per research R-03).
**Server name**: `emergency-assistance-funding`, version `0.1.0`. **Capabilities**: `tools` only. There are no resources or prompts.

Tool names are **stable**: they are never renamed, and a breaking change gets a new name. Each tool publishes `name`, `title`, `description`, `inputSchema` and `outputSchema`, all generated from the same Zod schemas that do validation (`z.toJSONSchema`). Every input object is **strict**: an unknown property gets **VALIDATION_ERROR** (FR-033).

## 1. Conventions

### 1.1 Caller identity

No tool takes an identity, role or nonprofit argument. The server resolves the caller on **every call** from the launch-time `EAF_STAFF_ID` (FR-030). The caller's nonprofit scopes every read and write (FR-034).

### 1.2 Check order on every `tools/call` (FR-035)

1. **Identity**: if `EAF_STAFF_ID` is missing or unknown → `UNAUTHENTICATED`.
2. **Role**: if the role isn't allowed for this tool (table §3) → `FORBIDDEN`.
3. **Input validation**: arguments are checked against the Zod schema → `VALIDATION_ERROR` with `fields[]`.
4. **Lookup** scoped to the caller's nonprofit → `NOT_FOUND`. Another nonprofit's IDs are handled exactly like IDs that don't exist.
5. **State and idempotency** → `already_applied`, `INVALID_TRANSITION` or `IDEMPOTENCY_CONFLICT`.
6. **Funds** (approve only) → `INSUFFICIENT_FUNDS`.

Steps 1–3 run before any database write transaction starts. Steps 4–6 run inside the write transaction after the rows are locked. Any failure rolls the transaction back (FR-040).

### 1.3 Result envelope (every tool)

Every `outputSchema` is the same envelope with a tool-specific `data` type. This is required because the SDK client validates `structuredContent` against `outputSchema` even when `isError: true` (R-03, Finding 1).

```jsonc
{
  "type": "object",
  "properties": {
    "ok":      { "type": "boolean" },
    "outcome": { "enum": ["applied", "already_applied"] },   // write tools, only when ok=true
    "data":    { /* tool-specific, only when ok=true */ },
    "error":   { "$ref": "#/$defs/Error" }                   // only when ok=false
  },
  "required": ["ok"]
}
```

`Error`:

| Field | Type | When |
|---|---|---|
| `code` | enum: `UNAUTHENTICATED` `FORBIDDEN` `VALIDATION_ERROR` `NOT_FOUND` `INVALID_TRANSITION` `INSUFFICIENT_FUNDS` `IDEMPOTENCY_CONFLICT` `INTERNAL_ERROR` | always |
| `message` | string, readable by a person | always |
| `fields` | `[{ path: string, message: string }]` | `VALIDATION_ERROR` |
| `currentStatus` | request status | `INVALID_TRANSITION` |
| `requestedCents`, `availableCents` | integers | `INSUFFICIENT_FUNDS` |

**How results are sent over MCP**:

- Success: `{ content: [{ type: "text", text: <JSON of envelope> }], structuredContent: <envelope>, isError: false }`.
- Business error: the same shape with `ok: false` and **`isError: true`**. These are tool results, **not** JSON-RPC errors.
- JSON-RPC errors are reserved for protocol faults: an unknown tool name (`-32602 InvalidParams`) or malformed JSON-RPC.
- `INTERNAL_ERROR` carries a generic message. Details are logged to stderr only and never include another nonprofit's data (FR-063, FR-064).

### 1.4 Shared object shapes

**Money**: amounts are integer cents (`…Cents`), with matching display strings (`…Usd`, e.g. `"300.00"`) produced from integers without floating-point arithmetic (FR-025).

**`StaffRef`**: `{ id: string, displayName: string, role: "case_worker"|"program_manager"|"finance" }`

**`Request`**:

```jsonc
{
  "id": "req_7c1e…",                      // string
  "status": "pending" | "approved" | "rejected" | "paid",
  "participant": { "id": "par_a1", "displayName": "Jordan Lee" },
  "fund": { "id": "fund_a1", "name": "Emergency Rent Fund" },
  "purpose": "rent" | "utilities" | "transportation" | "other",
  "description": "string (1–500)",
  "amountCents": 30000, "amountUsd": "300.00",
  "submittedBy": StaffRef, "submittedAt": "ISO-8601",
  "decision": null | { "decision": "approved"|"rejected", "by": StaffRef, "at": "ISO-8601",
                       "reason": "string|null", "note": "string|null" },
  "payment": null | Payment
}
```

**`Payment`**: `{ id: "pay_…", status: "completed", amountCents, amountUsd, recordedBy: StaffRef, recordedAt, reference: "SIM-…" }`. `status` is an enum whose only value is `completed` ([data-model.md](../data-model.md) `payments.status`).

**`HistoryEntry`**: `{ action: "submitted"|"approved"|"rejected"|"paid", fromStatus: string|null, toStatus, amountCents, actor: StaffRef, at, reasonOrNote: string|null }`

**`FundBalance`**: `{ id, name, allocationCents, committedCents, paidCents, availableCents, allocationUsd, committedUsd, paidUsd, availableUsd }`

### 1.5 Input field rules (shared)

| Field | Schema |
|---|---|
| `requestId` | string, `^req_[0-9a-f-]{36}$` |
| `participantId`, `fundId` | string, `^[a-z0-9_]{1,64}$` |
| `purpose` | enum `rent` `utilities` `transportation` `other` |
| `description`, `reason` | string, trimmed, length 1–500 after trimming |
| `note` | optional string, trimmed, length 1–500 |
| `amountCents` | integer, 1–100,000,000. A non-integer, a string or a value out of range gets VALIDATION_ERROR (A-07, FR-026). |
| `idempotencyKey` | optional string, 1–100, `^[A-Za-z0-9._:-]+$` |
| `status` filter | enum of the four statuses |

## 2. Tools

### 2.1 `list_participants`

- **Description**: "List participants in your nonprofit. Use the returned id as participantId when submitting a request."
- **Requirements**: FR-050, FR-034. **Roles**: all. **Side effects**: none. **Retry**: safe.
- **Input**: `{}`, with no properties allowed.
- **Output `data`**: `{ participants: [{ id, displayName }] }`, ordered by `displayName`.

```json
{ "name": "list_participants", "arguments": {} }
```
```json
{ "ok": true, "data": { "participants": [ { "id": "par_a1", "displayName": "Jordan Lee" }, { "id": "par_a2", "displayName": "Sam Rivera" } ] } }
```

### 2.2 `list_funds`

- **Description**: "List your nonprofit's funds with allocation, committed, paid and available amounts in USD cents."
- **Requirements**: FR-050, FR-020, FR-053. **Roles**: all. **Side effects**: none. **Retry**: safe.
- **Input**: `{}`.
- **Output `data`**: `{ funds: FundBalance[] }`, ordered by `name`.

### 2.3 `submit_request`

- **Description**: "Submit an emergency assistance request for an existing participant against one of your nonprofit's funds. Does not reserve money. Optionally pass idempotencyKey so retries never create duplicates."
- **Requirements**: FR-001 to FR-006, FR-014, FR-042, FR-033. **Roles**: `case_worker`.
- **Input**:

| Field | Required | Notes |
|---|---|---|
| `participantId` | yes | must exist in the caller's nonprofit, otherwise NOT_FOUND |
| `fundId` | yes | must exist in the caller's nonprofit, otherwise NOT_FOUND |
| `purpose` | yes | enum |
| `description` | yes | 1–500 after trimming |
| `amountCents` | yes | 1–100,000,000 |
| `idempotencyKey` | no | scoped to (nonprofit, submitting staff) |

- **Side effects**: inserts one `assistance_requests` row (`pending`) and one `submitted` event. **No change to funds.**
- **Output `data`**: `{ request: Request }`. `outcome` is `applied` for a new request, `already_applied` for a key replay.
- **Retry**:
  - Same key with the same normalized fields → `already_applied`, returning the existing request in its current state (which may by now be approved or paid).
  - Same key with any field different → `IDEMPOTENCY_CONFLICT`, nothing created.
  - No key → every valid call creates a new request.
  - A call that fails validation or lookup doesn't use up the key.
- **Errors**: UNAUTHENTICATED, FORBIDDEN, VALIDATION_ERROR, NOT_FOUND, IDEMPOTENCY_CONFLICT.

```json
{ "name": "submit_request", "arguments": {
  "participantId": "par_a1", "fundId": "fund_a1", "purpose": "rent",
  "description": "December rent shortfall", "amountCents": 30000, "idempotencyKey": "cw-a-2026-12-02-001" } }
```

Example validation error (`amountCents: 30000.5`, plus an extra `role` field):

```json
{ "ok": false, "error": { "code": "VALIDATION_ERROR", "message": "Invalid arguments for submit_request.",
  "fields": [ { "path": "amountCents", "message": "Expected an integer number of cents" },
              { "path": "role", "message": "Unrecognized field" } ] } }
```

Example idempotency conflict:

```json
{ "ok": false, "error": { "code": "IDEMPOTENCY_CONFLICT",
  "message": "idempotencyKey 'cw-a-2026-12-02-001' was already used for a request with different details." } }
```

### 2.4 `get_request`

- **Description**: "Get one assistance request with its status, decision, payment and full history."
- **Requirements**: FR-051, FR-014, FR-034. **Roles**: all. **Side effects**: none. **Retry**: safe.
- **Input**: `{ requestId }`.
- **Output `data`**: `{ request: Request, history: HistoryEntry[] }`, with history ordered by event id.
- **Errors**: UNAUTHENTICATED, VALIDATION_ERROR, NOT_FOUND (including another nonprofit's request).

### 2.5 `list_requests`

- **Description**: "List your nonprofit's assistance requests, newest first, optionally filtered by status, fund or participant."
- **Requirements**: FR-052, FR-034, A-11. **Roles**: all. **Side effects**: none.
- **Input**: `{ status?, fundId?, participantId? }`. An ID filter that belongs to another nonprofit just matches nothing, so the result is an empty list, not an error.
- **Output `data`**: `{ requests: Request[] }`, ordered by `submittedAt` descending, then `id`.

### 2.6 `approve_request`

- **Description**: "Approve a pending request and reserve its full amount from the fund. Fails with INSUFFICIENT_FUNDS if the fund's available amount is less than the request amount. Safe to retry."
- **Requirements**: FR-011, FR-012, FR-013, FR-014, FR-021, FR-022, FR-041, FR-043. **Roles**: `program_manager`.
- **Input**: `{ requestId, note? }`.
- **Side effects** (one transaction): lock the fund, then the request. `pending → approved`, `committed_cents += amount`, write decision fields and an `approved` event.
- **Outcomes**:

| Current status | Result |
|---|---|
| pending, enough available | `applied`; request `approved` |
| pending, not enough available | `INSUFFICIENT_FUNDS` (`requestedCents`, `availableCents`); request stays `pending` |
| approved or paid | `already_applied`; current request returned, nothing changed. A different `note` on a retry is ignored. |
| rejected | `INVALID_TRANSITION` (`currentStatus: "rejected"`) |

- **Output `data`**: `{ request: Request, fund: FundBalance }`, with the fund balance after the call.

```json
{ "name": "approve_request", "arguments": { "requestId": "req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00" } }
```

Example insufficient funds (`fund_a2` after one $300 approval):

```json
{ "ok": false, "error": { "code": "INSUFFICIENT_FUNDS",
  "message": "Fund 'Utility Relief Fund' has 200.00 available; request needs 300.00.",
  "requestedCents": 30000, "availableCents": 20000 } }
```

### 2.7 `reject_request`

- **Description**: "Reject a pending request. A reason is required. Funding is not changed. Safe to retry."
- **Requirements**: FR-011 to FR-014, FR-024, FR-041. **Roles**: `program_manager`.
- **Input**: `{ requestId, reason }`. `reason` is required, 1–500 after trimming (FR-013).
- **Side effects**: lock the request. `pending → rejected`, write decision fields and reason, and a `rejected` event. Funds are untouched.
- **Outcomes**: pending → `applied`. rejected → `already_applied`, and the original reason is kept. approved or paid → `INVALID_TRANSITION`.
- **Output `data`**: `{ request: Request }`.

```json
{ "ok": false, "error": { "code": "INVALID_TRANSITION",
  "message": "Request cannot be rejected because it is approved.", "currentStatus": "approved" } }
```

### 2.8 `record_payment`

- **Description**: "Record the simulated full payment for an approved request. The amount is taken from the request. Moves the amount from committed to paid exactly once. Safe to retry: a repeat returns the existing payment."
- **Requirements**: FR-011, FR-012, FR-014, FR-023, FR-028, FR-041, FR-043. **Roles**: `finance`.
- **Input**: `{ requestId }`. There is **no amount argument**, because the amount comes from the request.
- **Side effects** (one transaction): lock the fund, then the request. Insert one `payments` row, set `approved → paid`, `committed_cents −= amount`, `paid_cents += amount`, and write a `paid` event.
- **Outcomes**: approved → `applied`. paid → `already_applied` with the **same `payment.id`** as the original. pending or rejected → `INVALID_TRANSITION`.
- **Output `data`**: `{ request: Request, payment: Payment, fund: FundBalance }`.

```json
{ "name": "record_payment", "arguments": { "requestId": "req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00" } }
```

### 2.9 `get_funding_summary`

- **Description**: "Funding summary for your nonprofit: per-fund allocation, committed, paid and available amounts, plus totals."
- **Requirements**: FR-020, FR-027, FR-053, SC-008. **Roles**: all. **Side effects**: none.
- **Input**: `{ fundId? }`. With a `fundId`, only that fund is returned. Another nonprofit's fund gets NOT_FOUND.
- **Output `data`**: `{ nonprofit: { id, name }, funds: FundBalance[], totals: { allocationCents, committedCents, paidCents, availableCents, …Usd } }`. The totals are summed in SQL as `bigint` and parsed safely (R-07).

## 3. Role matrix (FR-032)

| Tool | case_worker | program_manager | finance |
|---|---|---|---|
| `list_participants`, `list_funds`, `get_request`, `list_requests`, `get_funding_summary` | ✓ | ✓ | ✓ |
| `submit_request` | ✓ | FORBIDDEN | FORBIDDEN |
| `approve_request`, `reject_request` | FORBIDDEN | ✓ | FORBIDDEN |
| `record_payment` | FORBIDDEN | FORBIDDEN | ✓ |

A role check fails before any state check, so a case worker retrying an approval gets FORBIDDEN, not already_applied (AS-5.12).

## 4. End-to-end example: submit, approve, pay, summary

This runs against one database, freshly reset, with three separate server processes, one per fixture identity. The `requestId`, timestamps and payment ID/reference below are illustrative. The demo prints the real values.

**Step 1: case worker** (`EAF_STAFF_ID=stf_a_cw`). `tools/list` returns the 9 tools in §2.

```json
{ "name": "submit_request", "arguments": { "participantId": "par_a1", "fundId": "fund_a1", "purpose": "rent",
  "description": "December rent shortfall", "amountCents": 30000, "idempotencyKey": "demo-001" } }
```
```json
{ "ok": true, "outcome": "applied", "data": { "request": {
  "id": "req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00", "status": "pending",
  "participant": { "id": "par_a1", "displayName": "Jordan Lee" },
  "fund": { "id": "fund_a1", "name": "Emergency Rent Fund" },
  "purpose": "rent", "description": "December rent shortfall", "amountCents": 30000, "amountUsd": "300.00",
  "submittedBy": { "id": "stf_a_cw", "displayName": "Casey Worker", "role": "case_worker" },
  "submittedAt": "2026-12-02T15:00:00.000Z", "decision": null, "payment": null } } }
```

`fund_a1` is still 1,000,000 / 0 / 0 / 1,000,000 cents.

**Step 2: program manager** (`EAF_STAFF_ID=stf_a_pm`)

```json
{ "name": "approve_request", "arguments": { "requestId": "req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00" } }
```
```json
{ "ok": true, "outcome": "applied", "data": {
  "request": { "id": "req_7c1e0b52-…", "status": "approved", "amountCents": 30000,
    "decision": { "decision": "approved", "by": { "id": "stf_a_pm", "displayName": "Morgan Manager", "role": "program_manager" },
                  "at": "2026-12-02T15:01:00.000Z", "reason": null, "note": null }, "payment": null, "…": "…" },
  "fund": { "id": "fund_a1", "name": "Emergency Rent Fund", "allocationCents": 1000000, "committedCents": 30000,
            "paidCents": 0, "availableCents": 970000, "allocationUsd": "10000.00", "committedUsd": "300.00",
            "paidUsd": "0.00", "availableUsd": "9700.00" } } }
```

**Step 3: finance** (`EAF_STAFF_ID=stf_a_fin`)

```json
{ "name": "record_payment", "arguments": { "requestId": "req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00" } }
```
```json
{ "ok": true, "outcome": "applied", "data": {
  "request": { "id": "req_7c1e0b52-…", "status": "paid", "…": "…" },
  "payment": { "id": "pay_3f9a6c1d-2b7e-4c80-8d11-5e6f7a8b9c0d", "status": "completed", "amountCents": 30000, "amountUsd": "300.00",
               "recordedBy": { "id": "stf_a_fin", "displayName": "Finley Finance", "role": "finance" },
               "recordedAt": "2026-12-02T15:02:00.000Z", "reference": "SIM-4F2A9C01B7E3" },
  "fund": { "id": "fund_a1", "allocationCents": 1000000, "committedCents": 0, "paidCents": 30000, "availableCents": 970000, "…": "…" } } }
```

Retrying the same call returns `"outcome": "already_applied"` with the **same** `payment.id` and the same fund balances.

**Step 4: finance reads the summary**

```json
{ "name": "get_funding_summary", "arguments": { "fundId": "fund_a1" } }
```
```json
{ "ok": true, "data": { "nonprofit": { "id": "np_a", "name": "Community Bridge" },
  "funds": [ { "id": "fund_a1", "name": "Emergency Rent Fund", "allocationCents": 1000000, "committedCents": 0,
               "paidCents": 30000, "availableCents": 970000, "allocationUsd": "10000.00", "committedUsd": "0.00",
               "paidUsd": "300.00", "availableUsd": "9700.00" } ],
  "totals": { "allocationCents": 1000000, "committedCents": 0, "paidCents": 30000, "availableCents": 970000,
              "allocationUsd": "10000.00", "committedUsd": "0.00", "paidUsd": "300.00", "availableUsd": "9700.00" } } }
```

That matches AS-1.1 to AS-1.3: $300.00 paid, $0.00 committed and $9,700.00 available.

## 5. Identity and boundary error examples

No `EAF_STAFF_ID`, or `EAF_STAFF_ID=stf_zz_unknown`, on any tool:

```json
{ "ok": false, "error": { "code": "UNAUTHENTICATED", "message": "No valid staff identity is configured for this server session." } }
```

`stf_a_cw` calling `approve_request`:

```json
{ "ok": false, "error": { "code": "FORBIDDEN", "message": "Role case_worker cannot use approve_request." } }
```

`stf_b_pm` calling `approve_request` on an `np_a` request:

```json
{ "ok": false, "error": { "code": "NOT_FOUND", "message": "Request not found." } }
```

The message is identical for a request that doesn't exist, so it doesn't reveal that the record exists in another nonprofit.
