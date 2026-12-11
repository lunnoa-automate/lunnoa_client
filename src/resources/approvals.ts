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

export type ApprovalInboxItem = {
  approvalId: string;
  executionId: string;
  nodeId: string;
  title: string;
  status: string;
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
  executionId: string;
  nodeId: string;
  approvalId?: string;
  terminal: boolean;
  canDecide: boolean;
  approval: Record<string, unknown>;
};

/**
 * Authenticated Approvals inbox helpers (workspace API; not Public API v1).
 */
export class ApprovalsResource {
  constructor(private readonly http: HttpClient) {}

  /**
   * @param options.status `pending` (default) for actionable items, or `done` for history.
   */
  async inbox(options?: {
    status?: 'pending' | 'done' | string;
  }): Promise<{ items: ApprovalInboxItem[]; nextCursor?: string }> {
    return this.http.get('/api/approvals/inbox', {
      query: { status: options?.status ?? 'pending' },
    });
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
}
