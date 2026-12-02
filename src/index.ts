#!/usr/bin/env node
// stdio entry point. stdout carries only MCP JSON-RPC; all logs go to stderr (FR-063).
// Never migrates or seeds: reset is a separate command (FR-062).
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveCaller } from './auth/identity.js';
import { ConfigError, loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { createLogger } from './log.js';
import { createServer } from './mcp/server.js';
import { tools } from './mcp/tools.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const pool = createPool(config.databaseUrl);
  pool.on('error', (error) => log.error('idle database client error', { error: error.message }));

  const server = createServer(
    { pool, log, resolveCaller: (staffId) => resolveCaller(pool, staffId) },
    tools,
    config.staffId,
  );

  let closing = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (closing) return;
    closing = true;
    log.info('shutting down', { reason });
    await server.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  server.onclose = () => void shutdown('transport closed');
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.stdin.on('end', () => void shutdown('stdin closed'));

  await server.connect(new StdioServerTransport());
  // A missing identity does not stop startup: discovery works, tool calls return UNAUTHENTICATED (FR-031).
  log.info('server started', { tools: tools.length, staffId: config.staffId ?? null });
}

main().catch((error: unknown) => {
  const message = error instanceof ConfigError || error instanceof Error ? error.message : String(error);
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: 'startup failed', error: message })}\n`);
  process.exit(1);
});
