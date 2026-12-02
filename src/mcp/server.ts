import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { dispatch, type DispatchDeps } from './dispatch.js';
import { envelopeSchema, toToolJsonSchema } from './schemas.js';
import { findTool, type AnyToolDefinition } from './tools.js';

export const SERVER_NAME = 'emergency-assistance-funding';
export const SERVER_VERSION = '0.1.0';

/**
 * Low-level MCP server (research.md R-03, plan.md C-1): we own tools/list and tools/call so that
 * the FR-035 check order and the result envelope apply to every call.
 */
export function createServer(deps: DispatchDeps, registry: readonly AnyToolDefinition[], staffId: string | undefined): Server {
  const server = new Server({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: { tools: {} } });

  const listed = registry.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toToolJsonSchema(tool.input, 'input'),
    outputSchema: toToolJsonSchema(envelopeSchema(tool.outputData), 'output'),
  }));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed as never }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = findTool(registry, request.params.name);
    if (!tool) {
      // Protocol fault, not a business error (research.md R-09).
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${request.params.name}`);
    }
    const { envelope, isError } = await dispatch(deps, tool, staffId, request.params.arguments);
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(envelope) }],
      structuredContent: envelope as unknown as Record<string, unknown>,
      isError,
    };
  });

  return server;
}
