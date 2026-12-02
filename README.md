# Emergency Assistance Funding (MCP server)

A headless MCP server (stdio) for **Community Bridge**, a fictional nonprofit. It replaces a spreadsheet workflow:

- **Case workers** submit emergency assistance requests.
- **Program managers** approve them (reserving funds) or reject them.
- **Finance** records one simulated full payment per approved request.
- Every role can read requests and funding summaries, **only within its own nonprofit**.

Money is exact integer USD cents. Funds can't be overspent, even under concurrent approvals. Retries never cause a second financial effect.

| Document | What it covers |
|---|---|
| [Specification](specs/001-emergency-assistance-funding/spec.md) (Revision 3) | Requirements FR-xxx, acceptance scenarios AS-x.y, assumptions, revision history |
| [Plan](specs/001-emergency-assistance-funding/plan.md) | Architecture, transactions and locking, security, verification and phases |
| [Tool contracts](specs/001-emergency-assistance-funding/contracts/mcp-tools.md) | The 9 MCP tools: inputs, outputs, errors, roles and examples |
| [Data model](specs/001-emergency-assistance-funding/data-model.md) | Schema, constraints, tenant-safe foreign keys, invariants |
| [Traceability](docs/traceability.md) | Requirement → code → test, with results |
| [AI workflow](docs/ai-workflow.md) · [Submission notes](docs/submission.md) | AI-use evidence; time, results, limitations |

## Requirements

- Node.js **22.12 or later, below 23** (`.nvmrc`)
- npm 10
- Docker with Compose v2
- Host port **5433** free

All dependencies are pinned to exact versions in `package-lock.json`. PostgreSQL is `postgres:17.12-alpine`, pinned by digest in `docker-compose.yml`.

## Setup

```bash
npm ci
```

```bash
cp .env.example .env
```

```bash
docker compose up -d --wait db
```

```bash
npm run db:reset
```

`db:reset` applies migrations, then wipes and reseeds the synthetic data: 2 nonprofits, 6 staff, 5 participants and 3 funds. It is the repeatable setup and reset command. **The server never migrates or seeds on startup.** To apply migrations alone:

```bash
npm run db:migrate
```

## Run the server

```bash
npm run build
```

```bash
EAF_STAFF_ID=stf_a_cw node dist/index.js
```

- **stdout carries only MCP JSON-RPC.** All logs are JSON lines on stderr.
- Launch with `node dist/index.js`, **not `npm start`**: npm writes a banner to stdout, which would corrupt the protocol.
- `DATABASE_URL` must be set, either in the environment or in the client's `env`.
- The caller's identity is the **fixture identity in `EAF_STAFF_ID`**, chosen when the server is launched. The server looks up its role and nonprofit on every call. If the variable is missing or unknown, the server still lists its tools, but every call returns `UNAUTHENTICATED`. Tool arguments can't change identity, role or nonprofit.

| Nonprofit | Case worker | Program manager | Finance | Funds (allocation) |
|---|---|---|---|---|
| `np_a` Community Bridge | `stf_a_cw` | `stf_a_pm` | `stf_a_fin` | `fund_a1` $10,000.00 · `fund_a2` $500.00 |
| `np_b` Harbor Relief | `stf_b_cw` | `stf_b_pm` | `stf_b_fin` | `fund_b1` $5,000.00 |

### MCP client configuration

Use one server entry per identity. Replace the path with your absolute path:

```json
{
  "mcpServers": {
    "eaf-caseworker": {
      "command": "node",
      "args": ["/absolute/path/to/repo/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://eaf:eaf@localhost:5433/eaf", "EAF_STAFF_ID": "stf_a_cw" }
    },
    "eaf-manager": {
      "command": "node",
      "args": ["/absolute/path/to/repo/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://eaf:eaf@localhost:5433/eaf", "EAF_STAFF_ID": "stf_a_pm" }
    },
    "eaf-finance": {
      "command": "node",
      "args": ["/absolute/path/to/repo/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://eaf:eaf@localhost:5433/eaf", "EAF_STAFF_ID": "stf_a_fin" }
    }
  }
}
```

### Tools

| Tool | Roles | Effect |
|---|---|---|
| `list_participants`, `list_funds`, `list_requests`, `get_request`, `get_funding_summary` | all | read only |
| `submit_request` | case worker | creates a Pending request; reserves nothing; optional `idempotencyKey` |
| `approve_request` | program manager | Pending → Approved; reserves the full amount or returns `INSUFFICIENT_FUNDS` |
| `reject_request` | program manager | Pending → Rejected; reason required; funding unchanged |
| `record_payment` | finance | Approved → Paid; moves the amount from committed to paid exactly once |

Every result is an envelope: `{ ok, outcome?: "applied" | "already_applied", data?, error?: { code, message, … } }`. Business errors come back as tool results with `isError: true`. Details are in the [tool contracts](specs/001-emergency-assistance-funding/contracts/mcp-tools.md).

## Test

```bash
npm test
```

This needs the database container running and `TEST_DATABASE_URL` set in `.env`. It runs unit tests, integration tests against real PostgreSQL (database `eaf_test`), and an end-to-end test that spawns the built server over the real stdio transport. Each part can also be run on its own:

```bash
npm run test:unit
```

```bash
npm run test:integration
```

```bash
npm run test:e2e
```

```bash
npm run typecheck
```

## Demo (no language model)

```bash
npm run db:reset && npm run demo
```

[scripts/demo.ts](scripts/demo.ts) builds the server, then uses the MCP SDK client with three fixture identities against one database:

1. Discover the 9 tools.
2. As the case worker, list participants and funds, then submit a $300 request.
3. As the program manager, approve it.
4. As finance, record the payment, then retry it to show the same payment ID comes back with `already_applied`.
5. Read the funding summary.

It exits with a non-zero code if any expected value differs. Expected final lines:

```text
request req_… status=paid
fund_a1 allocation=10000.00 committed=0.00 paid=300.00 available=9700.00
payment retry outcome=already_applied same_payment_id=true
history: submitted → approved → paid

DEMO OK
```

## How competing approvals are handled

Each approval runs in one READ COMMITTED transaction:

1. Lock the **fund row** (`SELECT … FOR UPDATE`), then the **request row**.
2. Re-check the request's status under the lock.
3. Reserve with a conditional `UPDATE funds … WHERE allocation − committed − paid >= amount`.

A second, competing approval waits on the fund lock. When the lock is granted, PostgreSQL re-reads the newest committed row, so the second approval sees the first one's reservation and fails cleanly with `INSUFFICIENT_FUNDS`. A `CHECK (committed + paid <= allocation)` constraint is a final database guard.

`tests/integration/concurrency.test.ts` proves the approvals really contend for the same lock, using `pg_stat_activity` and `pg_blocking_pids()`. A negative control showed the test fails when the lock is removed (see [docs/ai-workflow.md](docs/ai-workflow.md)).

## Project layout

```text
src/        index.ts (stdio entry) · config · log (stderr)
            auth/ (identity, role matrix) · mcp/ (schemas, tools, dispatch, server)
            services/ (requests: transactions · queries: reads) · db/ · domain/
migrations/ 001_init.sql (schema, constraints) · 002_triggers.sql (immutability, append-only history)
scripts/    reset.ts · seed-data.ts · demo.ts
tests/      unit/ · integration/ · e2e/ · helpers/
```
