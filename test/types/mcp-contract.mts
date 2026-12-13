import type {
  McpSession,
  connectFixtureMcp,
  connectTrustedMcp,
  mcpPageContract
} from '../../src/mcp/session.mts';
import type { prepareSkillMcpExtensions } from '../../src/mcp/extensions.mts';
declare const session: McpSession;
declare const fixture: typeof connectFixtureMcp;
declare const connect: typeof connectTrustedMcp;
declare const assemble: typeof prepareSkillMcpExtensions;
declare const scope: typeof mcpPageContract;
void scope([{ documentId: 'a', pages: 2 }]);
void assemble({ skillRoot: 'fixtures/skills', connect: fixture });
const answer = await session.call('read_page', { documentId: 'a', page: 1 }, { modelCallId: 'a' });
const id: number = answer.mcp.protocolRequestId;
const modelId: string = answer.mcp.modelCallId;
const closed: true = (await session.close()).closed;
void id;
void modelId;
void closed;
// @ts-expect-error Page counts must be numeric.
void scope([{ documentId: 'a', pages: '2' }]);
// @ts-expect-error Discovery never authorizes unrelated tools.
void session.call('write_page', { documentId: 'a', page: 1 }, { modelCallId: 'a' });
// @ts-expect-error An acquired page needs explicit call identity.
void session.call('read_page', { documentId: 'a', page: 1 });
// @ts-expect-error Argument data cannot override transport configuration.
void session.call('read_page', { documentId: 'a', page: 1, path: 'x' }, { modelCallId: 'a' });
// @ts-expect-error A host must explicitly supply the SDK transport.
void connect({ serverName: 'synthetic', documents: [{ documentId: 'a', pages: 2 }] });
// @ts-expect-error Both a trusted catalog source and connector are required.
void assemble({ connect: fixture });
// @ts-expect-error Only known synthetic modes are permitted.
void fixture({ mode: 'untrusted' });
