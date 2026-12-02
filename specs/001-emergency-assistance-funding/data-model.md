# Data Model: Emergency Assistance Funding

**Feature**: [spec.md](spec.md) (Revision 3) | **Plan**: [plan.md](plan.md) | **Research**: [research.md](research.md)

This is the PostgreSQL 17 schema, written as one SQL migration (`migrations/001_init.sql`). Names use snake_case in the database and camelCase at the MCP boundary.

## Identifiers

| Entity | Primary key | Format | Source |
|---|---|---|---|
| Nonprofit | `id text` | `np_a`, `np_b` | seed |
| Staff | `id text` | `stf_a_cw`, `stf_a_pm`, `stf_a_fin`, `stf_b_*` | seed. This is also the fixture identity value for `EAF_STAFF_ID`. |
| Participant | `id text` | `par_a1`, `par_a2`, `par_b1` | seed |
| Fund | `id text` | `fund_a1`, `fund_a2`, `fund_b1` | seed |
| Assistance request | `id text` | `req_` + UUID v4 | `'req_' || gen_random_uuid()` |
| Payment | `id text` | `pay_` + UUID v4 | `'pay_' || gen_random_uuid()` |
| Request event | `id bigint` | identity column | database |

Seed IDs match `^[a-z0-9_]{1,64}$`, and request and payment IDs match `^(req|pay)_[0-9a-f-]{36}$`. A malformed ID gets **VALIDATION_ERROR**. A well-formed ID that doesn't exist in the caller's nonprofit gets **NOT_FOUND** (FR-034).

Mapping from the spec's fixture names to IDs: NP-A → `np_a`, NP-B → `np_b`, `cw-a` → `stf_a_cw`, `pm-a` → `stf_a_pm`, `fin-a` → `stf_a_fin`, `P-A1` → `par_a1`, `F-A1` → `fund_a1`, `F-A2` → `fund_a2`, `F-B1` → `fund_b1`.

## Tables

### `nonprofits`

| Column | Type | Constraints |
|---|---|---|
| `id` | text | PK |
| `name` | text | NOT NULL, unique |

### `staff` (FR-030, A-02, A-03)

| Column | Type | Constraints |
|---|---|---|
| `id` | text | PK |
| `nonprofit_id` | text | NOT NULL, FK → `nonprofits(id)` |
| `display_name` | text | NOT NULL |
| `role` | text | NOT NULL, `CHECK (role IN ('case_worker','program_manager','finance'))` |
| | | `UNIQUE (nonprofit_id, id)`, the target of composite FKs |

There is one role per identity (A-03). An identity can't belong to more than one nonprofit, because `nonprofit_id` is a single column.

### `participants` (read-only, A-12)

| Column | Type | Constraints |
|---|---|---|
| `id` | text | PK |
| `nonprofit_id` | text | NOT NULL, FK → `nonprofits(id)` |
| `display_name` | text | NOT NULL |
| | | `UNIQUE (nonprofit_id, id)` |

### `funds` (FR-020 to FR-027)

| Column | Type | Constraints |
|---|---|---|
| `id` | text | PK |
| `nonprofit_id` | text | NOT NULL, FK → `nonprofits(id)` |
| `name` | text | NOT NULL |
| `allocation_cents` | bigint | NOT NULL, `CHECK (allocation_cents BETWEEN 0 AND 100000000000000)` |
| `committed_cents` | bigint | NOT NULL DEFAULT 0, `CHECK (committed_cents >= 0)` |
| `paid_cents` | bigint | NOT NULL DEFAULT 0, `CHECK (paid_cents >= 0)` |
| | | `CHECK (committed_cents + paid_cents <= allocation_cents)`, the database guard against overspending |
| | | `UNIQUE (nonprofit_id, id)` |

**Available** is never stored: `allocation_cents − committed_cents − paid_cents`. It is calculated in SQL when read.

### `assistance_requests` (FR-001 to FR-013, FR-042)

| Column | Type | Constraints |
|---|---|---|
| `id` | text | PK, default `'req_' || gen_random_uuid()` |
| `nonprofit_id` | text | NOT NULL |
| `participant_id` | text | NOT NULL. Composite FK `(nonprofit_id, participant_id)` → `participants(nonprofit_id, id)` |
| `fund_id` | text | NOT NULL. Composite FK `(nonprofit_id, fund_id)` → `funds(nonprofit_id, id)` |
| `purpose` | text | NOT NULL, `CHECK (purpose IN ('rent','utilities','transportation','other'))` |
| `description` | text | NOT NULL, `CHECK (char_length(description) BETWEEN 1 AND 500)` |
| `amount_cents` | integer | NOT NULL, `CHECK (amount_cents BETWEEN 1 AND 100000000)` (A-07) |
| `status` | text | NOT NULL DEFAULT `'pending'`, `CHECK (status IN ('pending','approved','rejected','paid'))` |
| `submitted_by_staff_id` | text | NOT NULL. Composite FK `(nonprofit_id, submitted_by_staff_id)` → `staff(nonprofit_id, id)` |
| `submitted_at` | timestamptz | NOT NULL DEFAULT `now()` |
| `idempotency_key` | text | NULL, `CHECK (char_length(idempotency_key) BETWEEN 1 AND 100)` |
| `decided_by_staff_id` | text | NULL. Composite FK `(nonprofit_id, decided_by_staff_id)` → `staff(nonprofit_id, id)` |
| `decided_at` | timestamptz | NULL |
| `rejection_reason` | text | NULL, length 1–500 |
| `approval_note` | text | NULL, length 1–500 |

State-consistency `CHECK` constraints (FR-010, FR-013):

- `(status = 'pending') = (decided_by_staff_id IS NULL AND decided_at IS NULL)`
- `(status = 'rejected') = (rejection_reason IS NOT NULL)`
- `approval_note IS NULL OR status IN ('approved','paid')`

Uniqueness:

- `UNIQUE (nonprofit_id, id)` and `UNIQUE (id, amount_cents)`. These are the targets of the payment composite FKs.
- Partial unique index `ux_request_idem ON (nonprofit_id, submitted_by_staff_id, idempotency_key) WHERE idempotency_key IS NOT NULL` (FR-042).

Indexes: `(nonprofit_id, submitted_at DESC)` for listing; `(nonprofit_id, status)`; `(fund_id, status)` for reconciliation.

Immutability (FR-006): a `BEFORE UPDATE` trigger raises an exception if `nonprofit_id`, `participant_id`, `fund_id`, `purpose`, `description`, `amount_cents`, `submitted_by_staff_id`, `submitted_at` or `idempotency_key` changes. Only the status and decision columns can change. This is a cheap backstop. If time runs short it is the first item cut, because the application has no edit path anyway.

### `payments` (FR-023, FR-028)

| Column | Type | Constraints |
|---|---|---|
| `id` | text | PK, default `'pay_' || gen_random_uuid()` |
| `nonprofit_id` | text | NOT NULL |
| `request_id` | text | NOT NULL, **`UNIQUE`**, so there is at most one payment per request |
| `amount_cents` | integer | NOT NULL |
| `recorded_by_staff_id` | text | NOT NULL. Composite FK `(nonprofit_id, recorded_by_staff_id)` → `staff(nonprofit_id, id)` |
| `recorded_at` | timestamptz | NOT NULL DEFAULT `now()` |
| `reference` | text | NOT NULL, unique, generated as `SIM-` + 12 upper-case hex characters (A-13) |
| `status` | `payment_status` (enum) | NOT NULL DEFAULT `'completed'` |
| | | Composite FK `(nonprofit_id, request_id)` → `assistance_requests(nonprofit_id, id)` |
| | | Composite FK `(request_id, amount_cents)` → `assistance_requests(id, amount_cents)`, so the payment amount always equals the request amount |

**Payment status enum**: `CREATE TYPE payment_status AS ENUM ('completed');`

- `completed` is the only value. Simulated payments are recorded in full in one step and never fail (FR-023, A-13). Partial payments, failures and refunds are out of scope.
- A payment row exists only when its request is `paid`, so `payments.status = 'completed'` always matches `assistance_requests.status = 'paid'`. The request status stays the workflow's single source of truth. `payments.status` describes only the payment record and has no transitions.
- If payment failures or refunds come into scope later, new values are added with `ALTER TYPE payment_status ADD VALUE …`, together with a spec revision defining the new transitions.

### `request_events` (FR-014, append-only)

| Column | Type | Constraints |
|---|---|---|
| `id` | bigint | PK, generated always as identity, which also gives the time order |
| `nonprofit_id` | text | NOT NULL |
| `request_id` | text | NOT NULL. Composite FK `(nonprofit_id, request_id)` → `assistance_requests(nonprofit_id, id)` |
| `action` | text | `CHECK (action IN ('submitted','approved','rejected','paid'))` |
| `from_status` | text | NULL for `submitted` |
| `to_status` | text | NOT NULL |
| `amount_cents` | integer | NOT NULL |
| `actor_staff_id` | text | NOT NULL. Composite FK `(nonprofit_id, actor_staff_id)` → `staff(nonprofit_id, id)` |
| `occurred_at` | timestamptz | NOT NULL DEFAULT `now()` |
| `reason_or_note` | text | NULL |

A trigger raises an exception on `UPDATE` or `DELETE`, so the table is append-only. The reset script uses `TRUNCATE`, which doesn't fire row triggers.

## How the schema prevents cross-nonprofit references

Every child table carries `nonprofit_id`. Every reference to another tenant-owned row is a **composite foreign key `(nonprofit_id, x_id)`** pointing at a `UNIQUE (nonprofit_id, id)` on the parent. As a result:

- A request can't reference another nonprofit's participant or fund, even if the application had a bug. The insert fails the FK.
- A request's submitter or decider, a payment's recorder and an event's actor must be staff of the **same** nonprofit.
- A payment and an event must belong to the same nonprofit as their request.

The application still scopes every query with `WHERE nonprofit_id = $caller_nonprofit`. That is the FR-034 behavior that produces **NOT_FOUND**. The composite FKs are a second, independent layer.

## State machine (FR-010 to FR-012)

```text
            approve (funds ok)          record_payment
 Pending ───────────────────▶ Approved ───────────────▶ Paid
    │
    │ reject (reason required)
    ▼
 Rejected
```

Rejected and Paid are terminal. Each transition in the database is a conditional update, for example `UPDATE assistance_requests SET status='approved', … WHERE id=$1 AND status='pending'`, run after the row is locked.

| Transition | Fund effect (same transaction) | Event row |
|---|---|---|
| (new) → Pending | none (FR-005) | `submitted` |
| Pending → Approved | `committed += amount`, guarded (FR-021) | `approved` |
| Pending → Rejected | none (FR-024) | `rejected` |
| Approved → Paid | `committed −= amount`, `paid += amount` (FR-023) | `paid`, plus one `payments` row |

## Source of truth and invariants

| Value | Source of truth | Invariant checked by tests (FR-027, SC-005) |
|---|---|---|
| Allocation | `funds.allocation_cents` (seed) | never changes (A-12) |
| Committed | `funds.committed_cents` | `= SUM(amount_cents) WHERE fund_id=f AND status='approved'` |
| Paid | `funds.paid_cents` | `= SUM(amount_cents) WHERE status='paid'` `= SUM(payments.amount_cents)` |
| Available | calculated | `allocation − committed − paid`, and `0 ≤ available ≤ allocation` |

`SUM()` over `bigint` or `integer` returns `numeric` or `bigint`. It is cast `::bigint` and parsed with `toSafeCents()`, which throws unless the value satisfies `Number.isSafeInteger` ([research.md](research.md) R-07).

## Seed data (FR-062)

| Nonprofit | Staff (role) | Participants | Funds (allocation) |
|---|---|---|---|
| `np_a` Community Bridge | `stf_a_cw` (case_worker), `stf_a_pm` (program_manager), `stf_a_fin` (finance) | `par_a1`, `par_a2`, `par_a3` | `fund_a1` Emergency Rent Fund (1,000,000 cents = $10,000.00), `fund_a2` Utility Relief Fund (50,000 cents = $500.00) |
| `np_b` Harbor Relief | `stf_b_cw`, `stf_b_pm`, `stf_b_fin` | `par_b1`, `par_b2` | `fund_b1` General Assistance Fund (500,000 cents = $5,000.00) |

Reset `TRUNCATE`s every table (`RESTART IDENTITY CASCADE`) and inserts the seed in one transaction. It never runs during normal server startup.
