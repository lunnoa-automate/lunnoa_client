import type { UIMessage } from 'ai';

/** Tool output status the server returns when a call was held for approval. */
export const PENDING_TOOL_APPROVAL_STATUS = 'pending_approval';

/** A tool call in the chat that opened an approval case instead of running. */
export interface ToolApprovalRequest {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  /** Id of the assistant message that holds the call. */
  messageId: string;
  /** The parameters the call will run with once approved. */
  input: unknown;
  /** Server text the agent was given, e.g. that the call is waiting. */
  message?: string;
}

type ToolLikePart = {
  type: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
};

function toolNameOf(part: ToolLikePart): string | undefined {
  if (part.type === 'dynamic-tool') return part.toolName;
  if (part.type.startsWith('tool-')) return part.type.slice('tool-'.length);
  return undefined;
}

/**
 * Reads a tool output and returns its approval id when the call is waiting
 * for approval (the agent has an approval policy and the call was gated).
 */
export function pendingApprovalIdOf(output: unknown): string | undefined {
  if (!output || typeof output !== 'object') return undefined;
  const o = output as { status?: unknown; approvalId?: unknown };
  return o.status === PENDING_TOOL_APPROVAL_STATUS && typeof o.approvalId === 'string'
    ? o.approvalId
    : undefined;
}

/**
 * Every tool call in the conversation that is or was held for approval, oldest first.
 * The messages keep the held output after a decision; read the current state
 * with `client.approvals.get(approvalId)`.
 */
export function getToolApprovalRequests(
  messages: readonly UIMessage[],
): ToolApprovalRequest[] {
  const out: ToolApprovalRequest[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const raw of message.parts ?? []) {
      const part = raw as ToolLikePart;
      const toolName = toolNameOf(part);
      if (!toolName || part.state !== 'output-available') continue;
      const approvalId = pendingApprovalIdOf(part.output);
      if (!approvalId) continue;
      const msg = (part.output as { message?: unknown }).message;
      out.push({
        approvalId,
        toolCallId: part.toolCallId ?? '',
        toolName,
        messageId: message.id,
        input: part.input,
        message: typeof msg === 'string' ? msg : undefined,
      });
    }
  }
  return out;
}
