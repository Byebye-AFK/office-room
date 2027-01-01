import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { MANAGER_ACTIONS } from './roles.js';

const url = process.env.OFFICE_MCP_URL;
const token = process.env.OFFICE_MCP_TOKEN;
const managerId = process.env.OFFICE_AGENT_ID;

const server = new McpServer({ name: 'office', version: '1.0.0' });

for (const { name, description, params, action } of MANAGER_ACTIONS) {
  const inputSchema = Object.fromEntries(
    Object.entries(params).map(([key, about]) => [key, z.string().describe(about)]),
  );
  server.registerTool(name, { description, inputSchema }, async (args) => {
    try {
      const res = await fetch(`${url}/tool/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-office-token': token },
        body: JSON.stringify({ managerId, args }),
      });
      const body = await res.json();
      if (!res.ok) return { isError: true, content: [{ type: 'text', text: body.error ?? 'Request failed.' }] };
      return { content: [{ type: 'text', text: String(body.result ?? 'Done.') }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

await server.connect(new StdioServerTransport());
