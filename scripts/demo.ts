// Reproducible MCP client demonstration (tasks.md T058, SC-007). No language model involved.
// Three fixture identities, one database, the real stdio transport:
//   case worker submits → program manager approves → finance pays (and retries) → funding summary.
// Run after a reset:  npm run db:reset && npm run demo
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../dist/index.js', import.meta.url));

interface Envelope {
  ok: boolean;
  outcome?: string;
  data?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  error?: { code: string; message: string };
}

const out = (line: string) => process.stdout.write(`${line}\n`);
const failures: string[] = [];
function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function connect(staffId: string): Promise<Client> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required (copy .env.example to .env).');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    // The SDK passes only a safe allow-list of env vars to the child, so set ours explicitly (research.md R-03).
    env: { ...getDefaultEnvironment(), DATABASE_URL: databaseUrl, EAF_STAFF_ID: staffId, LOG_LEVEL: 'warn' },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'eaf-demo', version: '0.1.0' });
  await client.connect(transport);
  await client.listTools(); // also primes output-schema validation for callTool
  return client;
}

async function call(client: Client, as: string, name: string, args: Record<string, unknown>): Promise<Envelope> {
  out(`\n→ [${as}] ${name} ${JSON.stringify(args)}`);
  const result = await client.callTool({ name, arguments: args });
  const env = result.structuredContent as unknown as Envelope;
  if (!env.ok) throw new Error(`${name} failed: ${env.error?.code} ${env.error?.message}`);
  out(`← ok outcome=${env.outcome ?? '(read)'}`);
  return env;
}

async function main(): Promise<void> {
  if (!existsSync(SERVER)) throw new Error('dist/index.js not found: run `npm run build` first.');
  const clients: Client[] = [];
  try {
    // 1. Case worker: discover tools, look up records, submit.
    const cw = await connect('stf_a_cw');
    clients.push(cw);
    const { tools } = await cw.listTools();
    out(`tools (${tools.length}): ${tools.map((t) => t.name).join(', ')}`);
    check('tool count', tools.length, 9);

    const participants = await call(cw, 'stf_a_cw', 'list_participants', {});
    out(`  participants: ${participants.data!.participants.map((p: { id: string; displayName: string }) => `${p.id} (${p.displayName})`).join(', ')}`);
    const funds = await call(cw, 'stf_a_cw', 'list_funds', {});
    out(`  funds: ${funds.data!.funds.map((f: { id: string; availableUsd: string }) => `${f.id} available=${f.availableUsd}`).join(', ')}`);

    const submitted = await call(cw, 'stf_a_cw', 'submit_request', {
      participantId: 'par_a1',
      fundId: 'fund_a1',
      purpose: 'rent',
      description: 'December rent shortfall',
      amountCents: 30000,
      idempotencyKey: 'demo-001',
    });
    const requestId: string = submitted.data!.request.id;
    out(`  request ${requestId} status=${submitted.data!.request.status} amount=${submitted.data!.request.amountUsd}`);

    // 2. Program manager approves.
    const pm = await connect('stf_a_pm');
    clients.push(pm);
    const approved = await call(pm, 'stf_a_pm', 'approve_request', { requestId });
    const f1 = approved.data!.fund;
    out(`  fund_a1 committed=${f1.committedUsd} available=${f1.availableUsd}`);

    // 3. Finance records payment, then retries it (as a client would after a lost response).
    const fin = await connect('stf_a_fin');
    clients.push(fin);
    const paid = await call(fin, 'stf_a_fin', 'record_payment', { requestId });
    out(`  payment ${paid.data!.payment.id} reference=${paid.data!.payment.reference} status=${paid.data!.payment.status}`);
    const retry = await call(fin, 'stf_a_fin', 'record_payment', { requestId });
    const samePayment = retry.data!.payment.id === paid.data!.payment.id;
    check('payment retry outcome', retry.outcome, 'already_applied');
    check('same payment id', samePayment, true);

    // 4. Finance reads the final funding summary.
    const summary = await call(fin, 'stf_a_fin', 'get_funding_summary', { fundId: 'fund_a1' });
    const f = summary.data!.funds[0];
    const final = await call(fin, 'stf_a_fin', 'get_request', { requestId });

    out('');
    out(`request ${requestId} status=${final.data!.request.status}`);
    out(`fund_a1 allocation=${f.allocationUsd} committed=${f.committedUsd} paid=${f.paidUsd} available=${f.availableUsd}`);
    out(`payment retry outcome=${retry.outcome} same_payment_id=${samePayment}`);
    out(`history: ${final.data!.history.map((h: { action: string }) => h.action).join(' → ')}`);

    check('final status', final.data!.request.status, 'paid');
    check('fund_a1 balances', [f.allocationUsd, f.committedUsd, f.paidUsd, f.availableUsd], ['10000.00', '0.00', '300.00', '9700.00']);
    check('history', final.data!.history.map((h: { action: string }) => h.action), ['submitted', 'approved', 'paid']);
  } finally {
    await Promise.all(clients.map((c) => c.close().catch(() => undefined)));
  }

  if (failures.length) {
    process.stderr.write(`\nDEMO FAILED (did you run \`npm run db:reset\` first?)\n${failures.map((x) => `  - ${x}`).join('\n')}\n`);
    process.exit(1);
  }
  out('\nDEMO OK');
}

main().catch((error: unknown) => {
  process.stderr.write(`demo failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
