# Prompts Used

## Prompt 1

Read assignment.md and create the initial feature specification for
Bonterra's Emergency Assistance Funding take-home in the standard
Spec Kit feature directory. Save the spec before any implementation.

Community Bridge needs a headless MCP application to replace its
spreadsheet workflow for emergency assistance requests. Case workers
submit requests for existing participants and funds. Program managers
approve or reject pending requests. Finance staff record a full simulated
payment against an approved request. All three roles can read records and
funding summaries within their own nonprofit.

Assign stable requirement IDs. Define the permitted state transitions,
validation, retry outcomes, nonprofit boundaries, and role permissions.
Submission and rejection leave funding unchanged. Approval atomically
reserves the full amount if sufficient funds are available. Payment moves
that amount from committed to paid exactly once. Available funding equals
allocation minus committed minus paid. Use exact USD cents. Requests
cannot be edited after submission.

Write acceptance scenarios for the $300 approval and payment against a
$10,000 fund, two $300 requests competing for $500, rejection,
insufficient funds, repeated approvals and payments, invalid inputs,
missing or unknown identities, and cross-nonprofit access. Include
expected request state and fund balances for each financial scenario.

Capture open business questions and explicit working assumptions,
especially how clients retry submissions, approvals, and payments.
Record this as the initial specification revision. Stop after saving and reviewing the spec. Do not start implementation.

## Prompt 2

Create the technical implementation plan for the Emergency Assistance Funding.

Read the original assignment and the reviewed feature spec.md. Use the existing requirement and assumption IDs. Treat the reviewed spec as the source of truth for business behavior. If the spec, assignment, and this prompt conflict, identify the conflict and propose a resolution before changing the business rules.

Produce plan.md, data-model.md, contracts/mcp-tools.md, and quickstart.md in the existing Spec Kit feature directory, following the repository's templates. Stop after generating and reviewing the planning artifacts. Do not write application code.

### 1. Technical Context

Use this stack and record it in the Technical Context section of plan.md:

- Runtime and language: Node.js with TypeScript.
- MCP server and demo client: @modelcontextprotocol/sdk over local stdio.
- Runtime schema validation: Zod.
- Database: PostgreSQL with integer cents for USD amounts.
- Database access: pg with SQL migrations and explicit transactions.
- Local database setup: Docker Compose.
- Tests: Vitest, with PostgreSQL integration tests and a stdio MCP end-to-end test.
- Package management: npm with a committed lockfile.

Specify the supported Node.js version and how dependencies and the PostgreSQL image will be pinned. Verify that the planned MCP SDK and Zod versions support the proposed tool schemas and structured outputs.

Keep the scope headless. Use a synthetic dataset, one currency, and simulated payments. Keep UI, REST endpoints, real payment integrations, production OAuth implementation, hosting, and LLM integration out of scope.

### 2. Architecture and Data Model

Describe the responsibilities of the stdio server, MCP tool handlers, identity and permission checks, workflow logic, and PostgreSQL access.

In data-model.md, define nonprofits, staff, participants, funds, assistance requests, and simulated payments. Include keys, relationships, ownership constraints, state fields, decision and payment metadata, and uniqueness constraints. Explain how the schema prevents cross-nonprofit references between participants, funds, requests, and payments.

Define the exact money representation in PostgreSQL and at the MCP boundary, including integer validation, the agreed request amount cap, and safe handling of aggregate values. State the source of truth for allocation, committed, paid, and available amounts.

### 3. Transactions and Retries

Define the PostgreSQL transaction boundaries, isolation level, and lock order for approval, rejection, and payment. Explain which rows each write locks and when request status and fund availability are read.

For competing approvals against the same fund, show why two $300 requests against $500 cannot both succeed. The outcome must be one Approved request, one Pending request, $300 committed, and $200 available. Explain how the second transaction sees the first transaction's committed changes.

For payment, describe how the request moves from Approved to Paid in the same transaction that records the single payment. Explain why a $300 payment on a $10,000 fund moves $300 from committed to paid and leaves $9,700 available.

Apply the retry behavior from the reviewed spec. Cover these cases:

- Concurrent submissions with the same idempotency key and payload.
- Reuse of a key with a different payload.
- Submissions without a key.
- Repeated approval or rejection, including approval retried after payment.
- Payment retried after the original commit succeeded and the response was lost. The retry must return the existing payment ID.
- An invalid transition, unauthorized action, or insufficient funds must leave business state unchanged.

Explain which database constraints enforce these guarantees and which checks run before returning an already-applied result.

### 4. MCP Request and Response Contracts

Create contracts/mcp-tools.md. Define discoverable tools for participant lookup, fund lookup, request creation, request retrieval, approval, rejection, simulated payment, and funding summaries.

For every tool, document:

- Stable tool name, description, and requirement IDs.
- Input schema with types, required and optional fields, and constraints.
- Output schema and an example structured success response.
- Business error codes and structured error examples. Explain how these are represented in the MCP tool response.
- Allowed roles, side effects, and retry behavior.

Show the tool name and JSON arguments for representative calls. For example, a $300 request uses amountCents: 30000 if that matches spec.md. The payment tool should derive the payment amount from the approved request. Resolve caller identity, role, and nonprofit on the server.

Include one full example where a case worker creates a request, a program manager approves it, and finance records payment and retrieves the final funding summary. Use distinct fixture identities and the same database.

### 5. Identity, Permissions, and Production Security

Explain how a trusted launcher or environment configuration selects a fixture identity and how the server resolves its role and nonprofit. Define what happens when identity is missing or unknown. Apply role and nonprofit checks to reads, writes, and retries. Explain how foreign IDs are handled without revealing whether the record exists. Tool arguments, prompts, and stored text cannot grant permissions.

Briefly describe how a future HTTP-hosted MCP server would integrate with an existing OAuth provider, validate access tokens, and map authenticated callers to nonprofit membership and business permissions. This is a design section only.

### 6. Setup, Verification, and Delivery

In quickstart.md, document the planned commands for installing dependencies, starting PostgreSQL, running migrations, seeding or resetting fixtures, starting the stdio server with a fixture identity, running tests, and running the demo. Keep reset separate from normal startup. Seed two synthetic nonprofits, each with participants, funds, and staff fixtures for all three roles. Send application logs to stderr and reserve stdout for MCP protocol traffic.

Map requirement IDs to planned implementation components and tests. Cover state transitions, funding calculations, insufficient funds, approval and payment retries, creation idempotency, invalid inputs, missing and unknown identities, role restrictions, and cross-nonprofit access.

Plan the competing-approvals test using two independent PostgreSQL connections and a way to verify the transactions contend for the same fund. Assert both request states and final fund totals. Include at least one automated test through the real MCP stdio transport, plus the reproducible demo that discovers tools and completes the workflow without an LLM.

### 7. Implementation Order and AI Review

Break the work into ordered phases with dependencies, completion criteria, and verification gates. Keep the scope within the assignment's three-hour active-work limit. Leave the detailed task list to $speckit-tasks.

Describe how to give the coding agent a bounded task using requirement IDs, scope, and acceptance checks, then review its diff and independently verify the result. Plan to capture three real examples of AI assistance covering requirements, implementation, and debugging or verification.

Preserve the initial spec and document significant revisions with reasons. Leave actual time spent, test results, known limitations, and deferred work for the final submission. Do not claim that planned checks have run.

After saving the planning artifacts, summarize the files created and any unresolved decisions that would affect implementation.
