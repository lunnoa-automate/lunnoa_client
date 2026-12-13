import type { UIMessage } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  isTerminalApprovalStatus,
  type ApprovalDecisionBody,
  type ApprovalInboxItem,
} from '../resources/approvals';
import {
  getToolApprovalRequests,
  type ToolApprovalRequest,
} from '../streaming/tool-approvals';
import { useLunnoaClient } from './auth';

export interface ToolApprovalState extends ToolApprovalRequest {
  /** Latest approval as the server reports it; undefined until first loaded. */
  approval?: ApprovalInboxItem;
  /** `pending` until approved, rejected or expired. */
  status: string;
  /** Approved and run: what the tool returned. */
  result?: unknown;
  /** True once the case is closed and, if approved, the tool has run. */
  settled: boolean;
}

export interface UseToolApprovalsOptions {
  /** Poll interval for open cases in ms. Default 5000. `0` loads once and stops. */
  pollIntervalMs?: number;
}

export interface UseToolApprovalsResult {
  approvals: ToolApprovalState[];
  /** Not settled yet: still open, or approved and the tool has not run yet. */
  pending: ToolApprovalState[];
  refresh: () => Promise<void>;
  /** Decide in place, for UIs that let an eligible approver answer from the chat. */
  decide: (approvalId: string, body: ApprovalDecisionBody) => Promise<void>;
}

function isSettled(item: ApprovalInboxItem | undefined): boolean {
  if (!item || !isTerminalApprovalStatus(item.status)) return false;
  if (item.status !== 'approved' || item.source !== 'agent_tool') return true;
  return Boolean(item.agentTool?.executedAt);
}

/**
 * Tracks tool calls in an agent chat that are waiting for approval.
 * Pass the messages from `useAgentChat`. Open cases are polled until they
 * are decided and the approved call has run; settled ones are not fetched again.
 *
 * ```tsx
 * const chat = useAgentChat(agentId);
 * const { pending, approvals } = useToolApprovals(chat.messages);
 * ```
 */
export function useToolApprovals(
  messages: readonly UIMessage[],
  options: UseToolApprovalsOptions = {},
): UseToolApprovalsResult {
  const client = useLunnoaClient();
  const clientRef = useRef(client);
  clientRef.current = client;
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;

  const requests = useMemo(() => getToolApprovalRequests(messages), [messages]);
  const idsKey = requests.map((r) => r.approvalId).join(',');
  const [byId, setById] = useState<Record<string, ApprovalInboxItem>>({});
  const byIdRef = useRef(byId);
  byIdRef.current = byId;

  const refresh = useCallback(async () => {
    const ids = idsKey ? idsKey.split(',') : [];
    const open = ids.filter((id) => !isSettled(byIdRef.current[id]));
    if (!open.length) return;
    const loaded = await Promise.all(
      open.map((id) =>
        clientRef.current.approvals.get(id).then(
          (item) => [id, item] as const,
          () => undefined,
        ),
      ),
    );
    setById((prev) => {
      const next = { ...prev };
      for (const entry of loaded) if (entry) next[entry[0]] = entry[1];
      return next;
    });
  }, [idsKey]);

  const decide = useCallback(
    async (approvalId: string, body: ApprovalDecisionBody) => {
      await clientRef.current.approvals.decide(approvalId, body);
      await refresh();
    },
    [refresh],
  );

  const approvals = useMemo<ToolApprovalState[]>(
    () =>
      requests.map((request) => {
        const approval = byId[request.approvalId];
        return {
          ...request,
          approval,
          status: approval?.status ?? 'pending',
          result: approval?.agentTool?.result,
          settled: isSettled(approval),
        };
      }),
    [requests, byId],
  );
  const allSettled = approvals.every((a) => a.settled);

  useEffect(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);

  useEffect(() => {
    if (!pollIntervalMs || pollIntervalMs <= 0 || allSettled) return;
    const id = setInterval(() => {
      void refresh().catch(() => undefined);
    }, pollIntervalMs);
    return () => clearInterval(id);
  }, [pollIntervalMs, refresh, allSettled]);

  return {
    approvals,
    pending: approvals.filter((a) => !a.settled),
    refresh,
    decide,
  };
}
