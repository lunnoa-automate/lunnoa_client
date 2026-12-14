import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  RequestItem,
  RequestSource,
  RequestType,
  RespondBody,
} from '../resources/requests';
import { useLunnoaClient } from './auth';

export type RequestsStatus = 'idle' | 'loading' | 'ready' | 'error';

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export interface UseRequestsOptions {
  /** Inbox filter; defaults to `pending`. `done` includes answered input requests. */
  status?: 'pending' | 'done' | string;
  /** Keep only one type. Filters the loaded page. */
  type?: RequestType;
  /** Keep only one source, e.g. `agent_tool` for agent tool approvals. Filters the loaded page. */
  source?: RequestSource;
  /** Poll interval in ms. Off by default. */
  pollIntervalMs?: number;
}

export interface UseRequestsResult {
  items: RequestItem[];
  status: RequestsStatus;
  error: Error | null;
  refresh: () => Promise<RequestItem[]>;
  /** Answers by request id (`values` for input, `decision` for approval), then refreshes. */
  respond: (requestId: string, body: RespondBody) => Promise<void>;
}

/**
 * Requests inbox for the current user: every source and type (workspace API).
 *
 * ```tsx
 * const { items, respond } = useRequests({ type: 'input' });
 * ```
 */
export function useRequests(options: UseRequestsOptions = {}): UseRequestsResult {
  const client = useLunnoaClient();
  const inboxStatus = options.status ?? 'pending';
  const type = options.type;
  const source = options.source;
  const pollIntervalMs = options.pollIntervalMs ?? 0;

  const [items, setItems] = useState<RequestItem[]>([]);
  const [status, setStatus] = useState<RequestsStatus>('idle');
  const [error, setError] = useState<Error | null>(null);
  const clientRef = useRef(client);
  clientRef.current = client;

  const refresh = useCallback(async (): Promise<RequestItem[]> => {
    setStatus((prev) => (prev === 'ready' ? prev : 'loading'));
    try {
      const result = await clientRef.current.requests.inbox({ status: inboxStatus });
      const all = result.items ?? [];
      const next = all.filter(
        (item) =>
          (!type || item.type === type) && (!source || item.source === source),
      );
      setItems(next);
      setError(null);
      setStatus('ready');
      return next;
    } catch (err) {
      const next = toError(err);
      setError(next);
      setStatus('error');
      throw next;
    }
  }, [inboxStatus, type, source]);

  const respond = useCallback(
    async (requestId: string, body: RespondBody) => {
      await clientRef.current.requests.respond(requestId, body);
      await refresh();
    },
    [refresh],
  );

  useEffect(() => {
    void refresh().catch(() => {
      // Error state already set in refresh.
    });
  }, [refresh]);

  useEffect(() => {
    if (!pollIntervalMs || pollIntervalMs <= 0) return;
    const id = setInterval(() => {
      void refresh().catch(() => {
        // Keep last good items.
      });
    }, pollIntervalMs);
    return () => clearInterval(id);
  }, [pollIntervalMs, refresh]);

  return { items, status, error, refresh, respond };
}

export interface UseRequestResult {
  /** The request of the step, with `fields` for input. Null until loaded or when no step waits. */
  request: RequestItem | null;
  status: RequestsStatus;
  error: Error | null;
  refresh: () => Promise<void>;
  /** Answers the step, then reloads it. Throws when no step is given. */
  respond: (body: RespondBody) => Promise<void>;
}

/**
 * The request of one waiting workflow step. Pass the execution id and the
 * `nodeId` of the step with status `NEEDS_INPUT`; pass `null` to do nothing.
 *
 * ```tsx
 * const { request, respond } = useRequest(executionId, waitingStep?.nodeId);
 * if (request?.type === 'input') await respond({ values: { iban } });
 * ```
 */
export function useRequest(
  executionId: string | null | undefined,
  nodeId: string | null | undefined,
): UseRequestResult {
  const client = useLunnoaClient();
  const [request, setRequest] = useState<RequestItem | null>(null);
  const [status, setStatus] = useState<RequestsStatus>('idle');
  const [error, setError] = useState<Error | null>(null);
  const clientRef = useRef(client);
  clientRef.current = client;

  const refresh = useCallback(async () => {
    if (!executionId || !nodeId) {
      setRequest(null);
      setStatus('idle');
      return;
    }
    setStatus((prev) => (prev === 'ready' ? prev : 'loading'));
    try {
      setRequest(await clientRef.current.requests.forNode(executionId, nodeId));
      setError(null);
      setStatus('ready');
    } catch (err) {
      setError(toError(err));
      setStatus('error');
    }
  }, [executionId, nodeId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const respond = useCallback(
    async (body: RespondBody) => {
      if (!executionId || !nodeId) {
        throw new Error('No step is waiting for a response.');
      }
      await clientRef.current.requests.respondForNode(executionId, nodeId, body);
      await refresh();
    },
    [executionId, nodeId, refresh],
  );

  return { request, status, error, refresh, respond };
}
