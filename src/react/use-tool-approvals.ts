import type { UIMessage } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  isSettledRequest,
  type RequestItem,
} from '../resources/requests';
import {
  getToolApprovalRequests,
  type ToolApprovalRequest,
} from '../streaming/tool-approvals';
import { useLunnoaClient } from './auth';

export interface ToolApprovalState extends ToolApprovalRequest {
  /** The request as the server reports it; undefined until first loaded. */
  request?: RequestItem;
  /** `pending` until approved, rejected or expired. */
  status: string;
  /** Approved and run: what the tool returned. */
  result?: unknown;
  /** True once the request is closed and, if approved, the tool has run. */
  settled: boolean;
}

export interface UseToolApprovalsOptions {
  /** Poll interval for open requests in ms. Default 5000. `0` loads once and stops. */
  pollIntervalMs?: number;
}

export interface UseToolApprovalsResult {
  approvals: ToolApprovalState[];
  /** Not settled yet: still open, or approved and the tool has not run yet. */
  pending: ToolApprovalState[];
  refresh: () => Promise<void>;
  /** Decide in place, for UIs that let an eligible approver answer from the chat. */
  decide: (
    requestId: string,
    body: { decision: 'approved' | 'rejected'; comment?: string },
  ) => Promise<void>;
}

/**
 * Tracks tool calls in an agent chat that are waiting for approval.
 * Pass the messages from `useAgentChat`. Open requests are polled until they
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

  const held = useMemo(() => getToolApprovalRequests(messages), [messages]);
  const idsKey = held.map((r) => r.requestId).join(',');
  const [byId, setById] = useState<Record<string, RequestItem>>({});
  const byIdRef = useRef(byId);
  byIdRef.current = byId;

  const refresh = useCallback(async () => {
    const ids = idsKey ? idsKey.split(',') : [];
    const open = ids.filter((id) => {
      const known = byIdRef.current[id];
      return !known || !isSettledRequest(known);
    });
    if (!open.length) return;
    const loaded = await Promise.all(
      open.map((id) =>
        clientRef.current.requests.get(id).then(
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

  const decide = useCallback<UseToolApprovalsResult['decide']>(
    async (requestId, body) => {
      await clientRef.current.requests.respond(requestId, body);
      await refresh();
    },
    [refresh],
  );

  const approvals = useMemo<ToolApprovalState[]>(
    () =>
      held.map((call) => {
        const request = byId[call.requestId];
        return {
          ...call,
          request,
          status: request?.status ?? 'pending',
          result: request?.agentTool?.result,
          settled: request ? isSettledRequest(request) : false,
        };
      }),
    [held, byId],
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
