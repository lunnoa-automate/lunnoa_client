import type { HttpClient } from '../core/http';

export type EligibleApprover = {
  workspaceUserId: string;
  email: string;
  name?: string;
};

/** Who asked for the approval. `system` when no person started it. */
export type ApprovalRequester = {
  /** mapped: the step's `requestedBy`; run: who started the run; system: no person. */
  source: 'mapped' | 'run' | 'system';
  workspaceUserId?: string;
  name?: string;
  email?: string;
  roleNames?: string[];
  /** A mapped `requestedBy` value that matched no workspace user. */
  label?: string;
};

export type ApprovalChangeRow = {
  /** Dot path of the field, e.g. `account.iban`. */
  field: string;
  label: string;
  before?: string;
  after?: string;
  change: 'added' | 'removed' | 'changed' | 'unchanged';
};

/**
 * What approvers see, frozen when the Request Approval step paused. Built from
 * the step's `instructions`/`description`, `details`, `before`/`after` and
 * `requestedBy` inputs. Values are display text.
 */
export type ApprovalRequest = {
  v: 1;
  requestedAt: string;
  description?: string;
  details?: Array<{ label: string; value: string }>;
  changes?: {
    /** No `before`: a new record. */
    isNew: boolean;
    changedCount: number;
    rows: ApprovalChangeRow[];
    truncated?: boolean;
  };
  requester?: ApprovalRequester;
};

/** Where an approval case came from. */
export type ApprovalSource = 'workflow' | 'agent_tool';

/** Approval states. `pending` and `partially_approved` are still open. */
export type ApprovalStatus =
  | 'pending'
  | 'partially_approved'
  | 'approved'
  | 'rejected'
  | 'expired';

export const TERMINAL_APPROVAL_STATUSES: readonly ApprovalStatus[] = [
  'approved',
  'rejected',
  'expired',
];

export function isTerminalApprovalStatus(status: string | undefined): boolean {
  return TERMINAL_APPROVAL_STATUSES.includes(status as ApprovalStatus);
}

/** The agent tool call behind an `agent_tool` approval. */
export type ApprovalAgentTool = {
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

export type ApprovalInboxItem = {
  approvalId: string;
  /** Null for agent tool approvals, which have no workflow execution. */
  executionId: string | null;
  /** `tool:<toolCallId>` for agent tool approvals. */
  nodeId: string;
  title: string;
  status: ApprovalStatus | (string & {});
  /** Absent on servers older than agent tool approvals: treat as `workflow`. */
  source?: ApprovalSource;
  /** Set when `source` is `agent_tool`. */
  agentTool?: ApprovalAgentTool;
  requiredCount: number;
  receivedApprovals: number;
  expiresAt?: string;
  createdAt?: string;
  updatedAt?: string;
  canDecide?: boolean;
  executionNumber?: number;
  executionName?: string;
  workflow?: { id: string; name: string };
  project?: { id: string; name: string };
  myDecision?: {
    decision: string;
    comment?: string;
    decidedAt?: string;
  };
  /** People who can still decide. The requester is left out under four-eyes. */
  eligibleApprovers?: EligibleApprover[];
  requestedBy?: ApprovalRequester;
  requestedAt?: string;
  /** Number of changed fields, when the request has a before/after comparison. */
  changeCount?: number;
  /** Four-eyes: the requester may not approve. */
  excludeRequester?: boolean;
  /** The caller is the requester. */
  isRequester?: boolean;
  /** Full snapshot. Only from `get()`, not from `inbox()`. */
  request?: ApprovalRequest;
  approval?: Record<string, unknown>;
};

export type ApprovalDecisionBody = {
  decision: 'approved' | 'rejected';
  comment?: string;
};

export type ApprovalDecisionResult = {
  /** Null for agent tool approvals. */
  executionId: string | null;
  nodeId: string;
  approvalId?: string;
  terminal: boolean;
  canDecide: boolean;
  approval: Record<string, unknown>;
};

/** Audit record of one approval: policy, frozen request with its hash, and every decision. */
export type ApprovalAttestation = {
  kind: 'approval-attestation';
  approvalId: string;
  workspaceId: string;
  executionId: string | null;
  nodeId: string;
  title: string;
  status: ApprovalStatus | (string & {});
  requiredCount: number;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string | null;
  policy: Record<string, unknown>;
  request?: ApprovalRequest;
  /** Hash of `request`; each decision records the hash it was made against. */
  requestHash: string;
  requestedByWorkspaceUserId?: string;
  source?: ApprovalSource;
  agentTool?: ApprovalAgentTool & { toolCallId?: string };
  decisions: Array<Record<string, unknown>>;
};

export type ApprovalInboxOptions = {
  /** `pending` (default) for actionable items, `done` for history, or a concrete status. */
  status?: 'pending' | 'done' | ApprovalStatus | (string & {});
  /** Page size, 1 to 100. Server default 50. */
  limit?: number;
  cursor?: string;
};

export type WaitForApprovalOptions = {
  /** Poll interval. Default 5 s. */
  intervalMs?: number;
  /** Give up after this long and throw. Default: wait until `signal` aborts. */
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** True for approvals opened by an agent tool call (CTO-599). */
export function isAgentToolApproval(
  item: Pick<ApprovalInboxItem, 'source'>,
): item is ApprovalInboxItem & { source: 'agent_tool'; agentTool: ApprovalAgentTool } {
  return item.source === 'agent_tool';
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

/**
 * Authenticated Approvals inbox helpers (workspace API; not Public API v1).
 */
export class ApprovalsResource {
  constructor(private readonly http: HttpClient) {}

  /** One page of the caller's inbox. Pass `nextCursor` back as `cursor` for the next page. */
  async inbox(
    options?: ApprovalInboxOptions,
  ): Promise<{ items: ApprovalInboxItem[]; nextCursor?: string }> {
    return this.http.get('/api/approvals/inbox', {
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
  ): AsyncGenerator<ApprovalInboxItem> {
    let cursor: string | undefined;
    do {
      const page = await this.inbox({ ...options, cursor });
      for (const item of page.items ?? []) yield item;
      cursor = page.nextCursor;
    } while (cursor);
  }

  /**
   * One approval with its full request snapshot (`request`).
   * Visible to eligible approvers, people who decided, and the requester.
   */
  async get(approvalId: string): Promise<ApprovalInboxItem> {
    return this.http.get(`/api/approvals/${approvalId}`);
  }

  async decide(
    approvalId: string,
    body: ApprovalDecisionBody,
  ): Promise<ApprovalDecisionResult> {
    return this.http.post(`/api/approvals/${approvalId}/decide`, { body });
  }

  /** Audit export: policy snapshot, frozen request and decision chain. Survives execution delete. */
  async attestation(approvalId: string): Promise<ApprovalAttestation> {
    return this.http.get(`/api/approvals/${approvalId}/attestation`);
  }

  /**
   * Polls until the approval is approved, rejected or expired, and returns it.
   * For agent tool approvals, the tool result arrives shortly after approval:
   * pass `untilToolExecuted` to wait for `agentTool.executedAt` too.
   */
  async waitForDecision(
    approvalId: string,
    options: WaitForApprovalOptions & { untilToolExecuted?: boolean } = {},
  ): Promise<ApprovalInboxItem> {
    const intervalMs = Math.max(options.intervalMs ?? 5_000, 250);
    const deadline =
      options.timeoutMs != null ? Date.now() + options.timeoutMs : undefined;
    for (;;) {
      const item = await this.get(approvalId);
      const decided = isTerminalApprovalStatus(item.status);
      const toolPending =
        options.untilToolExecuted &&
        item.status === 'approved' &&
        isAgentToolApproval(item) &&
        !item.agentTool?.executedAt;
      if (decided && !toolPending) return item;
      if (deadline != null && Date.now() + intervalMs > deadline) {
        throw new Error(
          `Approval ${approvalId} is still ${item.status} after ${options.timeoutMs} ms`,
        );
      }
      await sleep(intervalMs, options.signal);
    }
  }
}
