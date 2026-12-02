import { resolveCaller } from '../../src/auth/identity.js';
import { silentLogger } from '../../src/log.js';
import { dispatch, type DispatchResult } from '../../src/mcp/dispatch.js';
import { findTool, tools } from '../../src/mcp/tools.js';
import { getTestPool } from './db.js';

/**
 * Calls a registered tool in-process as the given fixture identity. Same code path as the MCP
 * server (identity → role → validation → handler), minus the stdio transport.
 */
export async function dispatchAs(staffId: string | undefined, toolName: string, args: unknown = {}): Promise<DispatchResult> {
  const tool = findTool(tools, toolName);
  if (!tool) throw new Error(`Tool ${toolName} is not registered`);
  const pool = getTestPool();
  return dispatch({ pool, log: silentLogger, resolveCaller: (id) => resolveCaller(pool, id) }, tool, staffId, args);
}
