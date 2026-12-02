# Quickstart: Emergency Assistance Funding

**Status**: Implemented. Every command below was run from a clean copy of the repository on 2026-12-02, and all succeeded. The real output is in `docs/submission.md`.

Links: [plan.md](plan.md) · [contracts/mcp-tools.md](contracts/mcp-tools.md) · [data-model.md](data-model.md)

## Prerequisites

- Node.js 22.12 or later, below 23. `.nvmrc` contains `22`.
- npm 10.
- Docker with Compose v2.
- Host port 5433 free.

## 1. Install

```bash
npm ci
```

This installs exactly what `package-lock.json` lists. Every direct dependency is pinned to an exact version (research R-02).

## 2. Start PostgreSQL

```bash
docker compose up -d --wait db
```

This starts `postgres:17.<minor>-alpine@sha256:<digest>`, pinned in `docker-compose.yml`. It creates databases `eaf` (dev and demo) and `eaf_test` (tests) on `localhost:5433`, user `eaf`, password `eaf`. These are local synthetic-data credentials only.

```bash
cp .env.example .env
```

`.env.example` contains:

```text
DATABASE_URL=postgres://eaf:eaf@localhost:5433/eaf
TEST_DATABASE_URL=postgres://eaf:eaf@localhost:5433/eaf_test
LOG_LEVEL=info
```

## 3. Migrate, then seed or reset (separate from startup)

```bash
npm run db:migrate
```

This applies `migrations/*.sql` in order and records each one in `schema_migrations`. It is idempotent.

```bash
npm run db:reset
```

This runs migrate, then truncates every table and loads the seed in a single transaction: two nonprofits, three staff each (one per role), participants and funds. Run it whenever you want a clean state. Normal server startup **never** migrates or seeds (FR-062).

Expected output, on stderr:

```text
reset complete: 2 nonprofits, 6 staff, 5 participants, 3 funds
```

## 4. Build and start the stdio server with a fixture identity

```bash
npm run build
```

```bash
EAF_STAFF_ID=stf_a_cw node dist/index.js
```

- stdout carries **only** MCP JSON-RPC. Logs go to stderr as JSON lines (FR-063).
- Launch with `node` directly, **not** `npm start`. npm prints a banner to stdout, which would corrupt the protocol stream.
- Fixture identities: `stf_a_cw`, `stf_a_pm`, `stf_a_fin` (Community Bridge) and `stf_b_cw`, `stf_b_pm`, `stf_b_fin` (Harbor Relief).
- If `EAF_STAFF_ID` is missing or unknown, the server still starts and lists its tools, but every tool call returns `UNAUTHENTICATED`.

Example MCP client configuration. Use one entry per identity, because the identity is fixed for each server process (A-02):

```json
{
  "mcpServers": {
    "eaf-caseworker": {
      "command": "node",
      "args": ["/absolute/path/to/repo/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://eaf:eaf@localhost:5433/eaf", "EAF_STAFF_ID": "stf_a_cw" }
    },
    "eaf-manager": { "command": "node", "args": ["/absolute/path/to/repo/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://eaf:eaf@localhost:5433/eaf", "EAF_STAFF_ID": "stf_a_pm" } },
    "eaf-finance": { "command": "node", "args": ["/absolute/path/to/repo/dist/index.js"],
      "env": { "DATABASE_URL": "postgres://eaf:eaf@localhost:5433/eaf", "EAF_STAFF_ID": "stf_a_fin" } }
  }
}
```

## 5. Run the tests

```bash
npm test
```

This runs every Vitest suite against `TEST_DATABASE_URL`. Test files run one at a time (`fileParallelism: false`), and each test resets the database first. Suites can also be run separately:

```bash
npm run test:unit
```

```bash
npm run test:integration
```

```bash
npm run test:e2e
```

- **test:unit**: money formatting and parsing, Zod schemas, the role matrix and the error envelope. No database needed.
- **test:integration**: workflow, funding, retries, idempotency, concurrency, tenancy and identity, against real PostgreSQL.
- **test:e2e**: builds and spawns `dist/index.js` over the real stdio transport, using the SDK `Client`.

```bash
npm run typecheck
```

## 6. Run the demo (no LLM)

```bash
npm run db:reset && npm run demo
```

`npm run demo` builds the server first. `scripts/demo.ts` uses the SDK `Client` with `StdioClientTransport`. It passes `env: { ...getDefaultEnvironment(), DATABASE_URL, EAF_STAFF_ID }` (research R-03, Finding 3) and runs these steps:

1. As `stf_a_cw`, `tools/list` prints the 9 tool names. It then calls `list_participants` and `list_funds`, and `submit_request` for `par_a1` / `fund_a1` / `rent` / `amountCents: 30000`.
2. As `stf_a_pm`, `approve_request`.
3. As `stf_a_fin`, `record_payment`, then the same call again to show `already_applied` with the same payment ID.
4. As `stf_a_fin`, `get_funding_summary` for `fund_a1`.

The demo exits with a non-zero code if any expected value differs. Expected final lines:

```text
request req_… status=paid
fund_a1 allocation=10000.00 committed=0.00 paid=300.00 available=9700.00
payment retry outcome=already_applied same_payment_id=true
```

## 7. Check the scenarios by hand (optional)

With an MCP client connected as described in §4, use the calls in [contracts/mcp-tools.md](contracts/mcp-tools.md) §4–§5 to check AS-1.x (main flow), AS-2.1 (two $300 requests against `fund_a2`'s $500) and AS-5.14 (`stf_b_pm` acting on an `np_a` request gets NOT_FOUND).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The client reports invalid JSON or a parse error on start | Something wrote to stdout. Usually the server was launched with `npm start`. | Launch with `node dist/index.js`. Send logs to stderr only. |
| Every call returns `UNAUTHENTICATED` | `EAF_STAFF_ID` isn't set in the client's `env`. The SDK only passes a safe list of environment variables to the child process. | Set it explicitly in the client config. |
| `ECONNREFUSED 5433` | The database isn't running. | `docker compose up -d --wait db` |
