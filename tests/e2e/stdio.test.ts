// tasks.md T030 — end-to-end through the real MCP stdio transport (FR-060, SC-007).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTestPool, resetDb, testDatabaseUrl } from '../helpers/db.js';

const SERVER = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

interface Session {
  client: Client;
  transportErrors: Error[];
  stderr: string[];
}

const sessions: Session[] = [];

async function connectAs(staffId: string | undefined): Promise<Session> {
  const env: Record<string, string> = { ...getDefaultEnvironment(), DATABASE_URL: testDatabaseUrl(), LOG_LEVEL: 'info' };
  if (staffId) env.EAF_STAFF_ID = staffId;
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], env, stderr: 'pipe' });
  const session: Session = { client: new Client({ name: 'eaf-e2e', version: '0.0.0' }), transportErrors: [], stderr: [] };
  transport.stderr?.on('data', (chunk: Buffer) => session.stderr.push(chunk.toString()));
  await session.client.connect(transport);
  // Any non-JSON-RPC line on stdout would surface here as a parse error.
  transport.onerror = (error) => session.transportErrors.push(error);
  // listTools also primes the client's outputSchema validators, so every callTool below
  // validates structuredContent against the published schema (research.md R-03).
  await session.client.listTools();
  sessions.push(session);
  return session;
}

interface Envelope {
  ok: boolean;
  outcome?: string;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

async function call(s: Session, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; env: Envelope }> {
  const result = await s.client.callTool({ name, arguments: args });
  const env = result.structuredContent as unknown as Envelope;
  // The text block mirrors the structured envelope.
  const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
  expect(JSON.parse(text)).toEqual(env);
  return { isError: result.isError === true, env };
}

beforeAll(async () => {
  await resetDb();
});

afterAll(async () => {
  await Promise.all(sessions.map((s) => s.client.close().catch(() => undefined)));
  await closeTestPool();
});

describe('MCP over stdio', () => {
  it('discovers tools with input and output schemas', async () => {
    const s = await connectAs('stf_a_cw');
    const { tools } = await s.client.listTools();
    // Exactly the 9 tools in contracts/mcp-tools.md §2 (tasks.md T057).
    expect(tools.map((t) => t.name).sort()).toEqual([
      'approve_request',
      'get_funding_summary',
      'get_request',
      'list_funds',
      'list_participants',
      'list_requests',
      'record_payment',
      'reject_request',
      'submit_request',
    ]);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type).toBe('object');
      expect(t.description?.length ?? 0).toBeGreaterThan(10);
    }
  });

  it('runs submit → approve → pay → summary with three fixture identities on one database', async () => {
    const cw = await connectAs('stf_a_cw');
    const pm = await connectAs('stf_a_pm');
    const fin = await connectAs('stf_a_fin');

    const submitted = await call(cw, 'submit_request', {
      participantId: 'par_a1',
      fundId: 'fund_a1',
      purpose: 'rent',
      description: 'December rent shortfall',
      amountCents: 30000,
    });
    expect(submitted.isError).toBe(false);
    const request = submitted.env.data!.request as { id: string; status: string };
    expect(request.status).toBe('pending');

    const approved = await call(pm, 'approve_request', { requestId: request.id });
    expect(approved.isError).toBe(false);
    expect(approved.env.data!.fund).toMatchObject({ committedCents: 30000, availableCents: 970000 });

    const paid = await call(fin, 'record_payment', { requestId: request.id });
    expect(paid.isError).toBe(false);
    expect((paid.env.data!.request as { status: string }).status).toBe('paid');

    const summary = await call(fin, 'get_funding_summary', { fundId: 'fund_a1' });
    expect(summary.isError).toBe(false);
    expect((summary.env.data!.funds as unknown[])[0]).toMatchObject({
      allocationCents: 1_000_000,
      committedCents: 0,
      paidCents: 30_000,
      availableCents: 970_000,
      paidUsd: '300.00',
      availableUsd: '9700.00',
    });

    for (const s of [cw, pm, fin]) {
      expect(s.transportErrors).toEqual([]);
      // Logs went to stderr as JSON lines.
      expect(s.stderr.join('')).toContain('"msg":"server started"');
    }
  });

  // tasks.md T050 — identity and role refusals through the real transport (AS-5.7, AS-5.8, AS-5.9).
  it.each([
    ['no EAF_STAFF_ID', undefined],
    ['an unknown EAF_STAFF_ID', 'stf_zz_unknown'],
  ])('with %s the server still lists tools but every call is UNAUTHENTICATED', async (_label, staffId) => {
    const s = await connectAs(staffId);
    const { tools } = await s.client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const [name, args] of [
      ['get_funding_summary', {}],
      ['submit_request', { participantId: 'par_a1', fundId: 'fund_a1', purpose: 'rent', description: 'x', amountCents: 1 }],
    ] as const) {
      const r = await call(s, name, args);
      expect(r.isError).toBe(true);
      expect(r.env).toEqual({
        ok: false,
        error: { code: 'UNAUTHENTICATED', message: 'No valid staff identity is configured for this server session.' },
      });
    }
    expect(s.transportErrors).toEqual([]);
  });

  it('a case worker calling approve_request gets FORBIDDEN as a structured tool error', async () => {
    const cw = await connectAs('stf_a_cw');
    const r = await call(cw, 'approve_request', { requestId: 'req_00000000-0000-4000-8000-000000000000' });
    expect(r.isError).toBe(true);
    expect(r.env.error).toEqual({ code: 'FORBIDDEN', message: 'Role case_worker cannot use approve_request.' });
  });

  it('an unknown tool name is a protocol error, not a tool result', async () => {
    const cw = await connectAs('stf_a_cw');
    await expect(cw.client.callTool({ name: 'delete_everything', arguments: {} })).rejects.toThrow(/Unknown tool/);
  });
});
