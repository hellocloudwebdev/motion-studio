import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMotionStudioMcpServer } from './register-tools.mjs';

export { createMotionStudioMcpServer };

const server = createMotionStudioMcpServer();
await server.connect(new StdioServerTransport());
