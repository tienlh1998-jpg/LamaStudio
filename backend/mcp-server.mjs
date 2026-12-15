import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { tools } from './mcp-contract.mjs';
import { createRequire } from 'node:module';

const { version } = createRequire(import.meta.url)('../package.json');
const server = new McpServer({ name: 'lamastudio', version });
const port = Number(process.env.LUMA_MCP_PORT || 4173);
const token = process.env.LUMA_MCP_TOKEN;
if (!token || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Set LUMA_MCP_TOKEN and a valid LUMA_MCP_PORT before starting the stdio server.');
}
const writes = new Set(['analyze_audio', 'analyze_audio_region', 'measure_loudness', 'generate_qc_report',
  'generate_difference_signal', 'render_preview', 'render_version', 'render_album', 'cancel_job', 'request_version_approval', 'adopt_approved_version']);
for (const [name, [description, shape]] of Object.entries(tools)) {
  server.registerTool(name, { description, inputSchema: z.strictObject(shape), annotations: { readOnlyHint: !writes.has(name), destructiveHint: false, openWorldHint: false } }, async args => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name, args }),
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      });
      const result = await response.json();
      return { isError: !response.ok, structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch {
      const result = { code: 'APP_UNAVAILABLE', error: 'The local LamaStudio MCP service could not be reached.' };
      return { isError: true, structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  });
}
await server.connect(new StdioServerTransport());
