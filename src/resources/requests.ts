import type { HttpClient } from '../core/http';

import {
  isTerminalApprovalStatus,
  type ApprovalAttestation,
  type ApprovalDecisionResult,
  type ApprovalInboxItem,
  type ApprovalInboxOptions,
  type WaitForApprovalOptions,
} from './approvals';

/** What a Request step asks for: a form (`input`) or a decision (`approval`). */
export type RequestType = 'input' | 'approval' | 'choice';

/** Request states. `submitted` is the finished state of an `input` request. */
export type RequestStatus =
  | 'pending'
  | 'partially_approved'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'submitted';

export const TERMINAL_REQUEST_STATUSES: readonly RequestStatus[] = [
  'approved',
  'rejected',
  'expired',
  'submitted',
];

export function isTerminalRequestStatus(status: string | undefined): boolean {
  return (
    isTerminalApprovalStatus(status) ||
    TERMINAL_REQUEST_STATUSES.includes(status as RequestStatus)
  );
}

/** One field of an `input` request. */
export type RequestField = {
  id: string;
  label: string;
  inputType: string;
  required: boolean;
  description?: string;
  options?: Array<{ label: string; value: string }>;
};

/**
 * One Request. Same shape as an approvals inbox item, with the type and the
 * form: `canRespond` and `fields`/`response` for `input`, `canDecide` for
 * `approval`. `fields` and `response` come only from `get()`.
 */
export type RequestItem = ApprovalInboxItem & {
  type?: RequestType;
  /** `input` only: the caller may answer now. */
  canRespond?: boolean;
  fields?: RequestField[];
  /** `input` only: the submitted values, once answered. */
  response?: Record<string, unknown>;
  /** `choice` only: the paths the person can pick. Answer with `{ pathId }`. */
  options?: Array<{ pathId: string; label: string }>;
};

/** `values` answers an `input` request; `decision` answers an `approval`. */
export type RespondBody =
  | { values: Record<string, unknown>; decision?: undefined; comment?: undefined }
  | { decision: 'approved' | 'rejected'; comment?: string; values?: undefined }
  | { pathId: string; values?: undefined; decision?: undefined };

/**
 * One resource for both Request types, backed by the workspace Requests API.
 * `approvals.*` keeps working for approvals.
 */
export class RequestsResource {
  constructor(private readonly http: HttpClient) {}

  /** One page of the caller's inbox, both types. */
  async inbox(
    options?: ApprovalInboxOptions,
  ): Promise<{ items: RequestItem[]; nextCursor?: string }> {
    return this.http.get('/api/requests/inbox', {
      query: {
        status: options?.status ?? 'pending',
        ...(options?.limit != null ? { limit: String(options.limit) } : {}),
        ...(options?.cursor ? { cursor: options.cursor } : {}),
      },
    });
  }

  /** Every inbox item across pages. */
  async *iterateInbox(
    options?: Omit<ApprovalInboxOptions, 'cursor'>,
  ): AsyncGenerator<RequestItem> {
    let cursor: string | undefined;
    do {
      const page = await this.inbox({ ...options, cursor });
      for (const item of page.items ?? []) yield item;
      cursor = page.nextCursor;
    } while (cursor);
  }

  /** One request with its fields (input) or request snapshot (approval). */
  async get(requestId: string): Promise<RequestItem> {
    return this.http.get(`/api/requests/${requestId}`);
  }

  /** The request of one workflow step. Use it with the `nodeId` of a waiting step. */
  async forNode(executionId: string, nodeId: string): Promise<RequestItem> {
    return this.http.get(`/api/executions/${executionId}/nodes/${nodeId}/requests`);
  }

  /** Answer by request id. Send `values` for an input request, `decision` for an approval. */
  async respond(
    requestId: string,
    body: RespondBody,
  ): Promise<Record<string, unknown>> {
    return this.http.post(`/api/requests/${requestId}/respond`, { body });
  }

  /** Answer the request of a waiting workflow step. */
  async respondForNode(
    executionId: string,
    nodeId: string,
    body: RespondBody,
  ): Promise<ApprovalDecisionResult | Record<string, unknown>> {
    return this.http.post(
      `/api/executions/${executionId}/nodes/${nodeId}/requests`,
      { body },
    );
  }

  /** Audit export, for approvals. */
  async attestation(requestId: string): Promise<ApprovalAttestation> {
    return this.http.get(`/api/approvals/${requestId}/attestation`);
  }

  /** Polls until the request is answered, rejected or expired, and returns it. */
  async waitForResponse(
    requestId: string,
    options: WaitForApprovalOptions = {},
  ): Promise<RequestItem> {
    const intervalMs = Math.max(options.intervalMs ?? 5_000, 250);
    const deadline =
      options.timeoutMs != null ? Date.now() + options.timeoutMs : undefined;
    for (;;) {
      const item = await this.get(requestId);
      if (isTerminalRequestStatus(item.status)) return item;
      if (deadline != null && Date.now() + intervalMs > deadline) {
        throw new Error(
          `Request ${requestId} is still ${item.status} after ${options.timeoutMs} ms`,
        );
      }
      await new Promise<void>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(options.signal.reason ?? new Error('Aborted'));
          return;
        }
        const timer = setTimeout(resolve, intervalMs);
        options.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(options.signal?.reason ?? new Error('Aborted'));
          },
          { once: true },
        );
      });
    }
  }
}
