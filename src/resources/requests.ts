import type { HttpClient } from '../core/http';

/**
 * Requests: everything a person is asked to answer.
 *
 * A request comes from a workflow's Request step (`source: 'workflow'`) or
 * from an agent tool call that needs sign-off (`source: 'agent_tool'`). It
 * asks for a form (`input`), a decision (`approval`) or a path (`choice`).
 * `lunnoa.requests` reads and answers all of them through one API.
 */

/** What a request asks for. */
export type RequestType = 'input' | 'approval' | 'choice';

/** Where a request came from. */
export type RequestSource = 'workflow' | 'agent_tool';

/**
 * Request states. `pending` and `partially_approved` are still open.
 * `submitted` is how an `input` or `choice` request finishes.
 */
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
  return TERMINAL_REQUEST_STATUSES.includes(status as RequestStatus);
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

/** One path a `choice` request offers. Answer with its `pathId`. */
export type RequestOption = { pathId: string; label: string };

/** A person who can still decide an `approval` request. */
export type EligibleApprover = {
  workspaceUserId: string;
  email: string;
  name?: string;
};

/** Who asked. `system` when no person started it. */
export type RequestRequester = {
  /** mapped: the step's `requestedBy`; run: who started the run; system: no person. */
  source: 'mapped' | 'run' | 'system';
  workspaceUserId?: string;
  name?: string;
  email?: string;
  roleNames?: string[];
  /** A mapped `requestedBy` value that matched no workspace user. */
  label?: string;
};

export type RequestChangeRow = {
  /** Dot path of the field, e.g. `account.iban`. */
  field: string;
  label: string;
  before?: string;
  after?: string;
  change: 'added' | 'removed' | 'changed' | 'unchanged';
};

/**
 * What the people asked see on an `approval` request, frozen when the step
 * paused. Built from the step's `instructions`, `details`, `before`/`after`
 * and `requestedBy` inputs. Values are display text.
 */
export type RequestSnapshot = {
  v: 1;
  requestedAt: string;
  description?: string;
  details?: Array<{ label: string; value: string }>;
  changes?: {
    /** No `before`: a new record. */
    isNew: boolean;
    changedCount: number;
    rows: RequestChangeRow[];
    truncated?: boolean;
  };
  requester?: RequestRequester;
};

/** The agent tool call behind an `agent_tool` request. */
export type RequestAgentTool = {
  toolName?: string;
  taskId?: string;
  taskName?: string;
  agent?: { id: string; name: string };
  /** Set once the approved call has run. */
  executedAt?: string;
  /** Tool parameters. Only from `get()`, not from `inbox()`. */
  input?: unknown;
  /** What the tool returned after approval. Only from `get()`. */
  result?: unknown;
};

/** One request, as the inbox lists it and `get()` returns it. */
export type RequestItem = {
  requestId: string;
  type: RequestType;
  source: RequestSource;
  /** Null for agent tool requests, which have no workflow execution. */
  executionId: string | null;
  /** `tool:<toolCallId>` for agent tool requests. */
  nodeId: string;
  title: string;
  status: RequestStatus | (string & {});
  expiresAt?: string;
  createdAt?: string;
  updatedAt?: string;
  /** `approval` only: the caller may approve or reject now. */
  canDecide?: boolean;
  /** `input` and `choice` only: the caller may answer now. */
  canRespond?: boolean;
  executionNumber?: number;
  executionName?: string;
  workflow?: { id: string; name: string };
  project?: { id: string; name: string };
  requestedBy?: RequestRequester;
  requestedAt?: string;
  /** The caller is the requester. */
  isRequester?: boolean;

  /** `input` only, from `get()`: the form. */
  fields?: RequestField[];
  /** `choice` only, from `get()`: the paths to pick from. */
  options?: RequestOption[];
  /** `input` and `choice`, from `get()`, once answered: the submitted values. */
  response?: Record<string, unknown>;

  /** `approval`: approvals needed to finish. */
  requiredCount: number;
  /** `approval`: approvals received so far. */
  receivedApprovals: number;
  /** `approval`: people who can still decide. The requester is left out under four-eyes. */
  eligibleApprovers?: EligibleApprover[];
  /** `approval`: the caller's own decision, once made. */
  myDecision?: {
    decision: string;
    comment?: string;
    decidedAt?: string;
  };
  /** `approval`: number of changed fields, when there is a before/after comparison. */
  changeCount?: number;
  /** `approval`, four-eyes: the requester may not approve. */
  excludeRequester?: boolean;
  /** `approval`, from `get()`: the full snapshot. */
  request?: RequestSnapshot;
  /** `approval`: the raw policy state. */
  approval?: Record<string, unknown>;

  /** `agent_tool` requests: the tool call. */
  agentTool?: RequestAgentTool;
};

/** `values` answers `input`, `pathId` answers `choice`, `decision` answers `approval`. */
export type RespondBody =
  | { values: Record<string, unknown>; pathId?: undefined; decision?: undefined; comment?: undefined }
  | { pathId: string; values?: undefined; decision?: undefined; comment?: undefined }
  | { decision: 'approved' | 'rejected'; comment?: string; values?: undefined; pathId?: undefined };

/** What answering an `approval` returns. */
export type ApprovalDecisionResult = {
  /** Null for agent tool requests. */
  executionId: string | null;
  nodeId: string;
  requestId?: string;
  terminal: boolean;
  canDecide: boolean;
  approval: Record<string, unknown>;
};

/** Audit record of a request: policy, frozen request with its hash, and every decision. */
export type RequestAttestation = {
  kind: 'approval-attestation';
  requestId: string;
  workspaceId: string;
  executionId: string | null;
  nodeId: string;
  title: string;
  status: RequestStatus | (string & {});
  requiredCount: number;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string | null;
  policy: Record<string, unknown>;
  request?: RequestSnapshot;
  /** Hash of `request`; each decision records the hash it was made against. */
  requestHash: string;
  requestedByWorkspaceUserId?: string;
  source?: RequestSource;
  agentTool?: RequestAgentTool & { toolCallId?: string };
  decisions: Array<Record<string, unknown>>;
};

export type RequestInboxOptions = {
  /** `pending` (default) for actionable items, `done` for history, or a concrete status. */
  status?: 'pending' | 'done' | RequestStatus | (string & {});
  /** Page size, 1 to 100. Server default 50. */
  limit?: number;
  cursor?: string;
};

export type WaitForResponseOptions = {
  /** Poll interval. Default 5 s. */
  intervalMs?: number;
  /** Give up after this long and throw. Default: wait until `signal` aborts. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Agent tool requests: the tool runs shortly after approval. Also wait for
   * `agentTool.executedAt`, so the returned item carries the tool result.
   */
  untilToolExecuted?: boolean;
};

/** True for requests opened by an agent tool call. */
export function isAgentToolRequest(
  item: Pick<RequestItem, 'source'>,
): item is RequestItem & { source: 'agent_tool'; agentTool: RequestAgentTool } {
  return item.source === 'agent_tool';
}

/**
 * Settled: finished and, for an approved agent tool request, the tool has run.
 * Nothing more will change on it.
 */
export function isSettledRequest(item: RequestItem): boolean {
  if (!isTerminalRequestStatus(item.status)) return false;
  if (item.status !== 'approved' || !isAgentToolRequest(item)) return true;
  return Boolean(item.agentTool?.executedAt);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The workspace Requests API (authenticated; not Public API v1). */
export class RequestsResource {
  constructor(private readonly http: HttpClient) {}

  /** One page of the caller's inbox, every source and type. Pass `nextCursor` back as `cursor`. */
  async inbox(
    options?: RequestInboxOptions,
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
    options?: Omit<RequestInboxOptions, 'cursor'>,
  ): AsyncGenerator<RequestItem> {
    let cursor: string | undefined;
    do {
      const page = await this.inbox({ ...options, cursor });
      for (const item of page.items ?? []) yield item;
      cursor = page.nextCursor;
    } while (cursor);
  }

  /** One request with its full detail: fields, options, snapshot or tool call. */
  async get(requestId: string): Promise<RequestItem> {
    return this.http.get(`/api/requests/${requestId}`);
  }

  /** The request of one workflow step. Use it with the `nodeId` of a waiting step. */
  async forNode(executionId: string, nodeId: string): Promise<RequestItem> {
    return this.http.get(`/api/executions/${executionId}/nodes/${nodeId}/requests`);
  }

  /** Answers any request by id, agent tool requests included. */
  async respond(
    requestId: string,
    body: RespondBody,
  ): Promise<ApprovalDecisionResult | Record<string, unknown>> {
    return this.http.post(`/api/requests/${requestId}/respond`, { body });
  }

  /** Answers the request of a waiting workflow step. */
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

  /** Audit export: policy snapshot, frozen request and decision chain. Survives execution delete. */
  async attestation(requestId: string): Promise<RequestAttestation> {
    return this.http.get(`/api/requests/${requestId}/attestation`);
  }

  /**
   * Polls until the request is answered, rejected or expired, and returns it.
   * Pass `untilToolExecuted` to also wait for an approved agent tool to run.
   */
  async waitForResponse(
    requestId: string,
    options: WaitForResponseOptions = {},
  ): Promise<RequestItem> {
    const intervalMs = Math.max(options.intervalMs ?? 5_000, 250);
    const deadline =
      options.timeoutMs != null ? Date.now() + options.timeoutMs : undefined;
    for (;;) {
      const item = await this.get(requestId);
      const done = options.untilToolExecuted
        ? isSettledRequest(item)
        : isTerminalRequestStatus(item.status);
      if (done) return item;
      if (deadline != null && Date.now() + intervalMs > deadline) {
        throw new Error(
          `Request ${requestId} is still ${item.status} after ${options.timeoutMs} ms`,
        );
      }
      await sleep(intervalMs, options.signal);
    }
  }
}
