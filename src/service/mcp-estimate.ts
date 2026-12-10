// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 section 4; M10, design §6.17.2): the definition-overhead estimate shown before
// opt-in: ceil(UTF-8 bytes / 4) of the serialized tools/list the xaibo-mcp server returns, for the four read tools and with control.
// Computed from the server's own fixed definitions (no model call, no live measurement).
import { toolDefs } from '../mcp/tools.ts';

const est = (control: boolean) => Math.ceil(Buffer.byteLength(JSON.stringify({ tools: toolDefs(control) })) / 4);
export const mcpEstimate = (): { read: number; control: number } => ({ read: est(false), control: est(true) });
