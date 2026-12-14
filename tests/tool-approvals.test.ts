import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';

import { HttpClient } from '../src/core/http';
import { defineAgent } from '../src/define';
import { agentDefinitionToUpsert } from '../src/resources/agents';
import {
  RequestsResource,
  isAgentToolRequest,
} from '../src/resources/requests';
import {
  getToolApprovalRequests,
  pendingRequestIdOf,
} from '../src/streaming/tool-approvals';
import { FAKE_API_KEY } from './fixtures';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

function requestsWith(fetchMock: typeof fetch) {
  return new RequestsResource(
    new HttpClient({ baseUrl: 'https://lunnoa.example', apiKey: FAKE_API_KEY, fetch: fetchMock }),
  );
}

const agentToolItem = (over: Record<string, unknown> = {}) => ({
  requestId: 'ap-1',
  type: 'approval',
  executionId: null,
  nodeId: 'tool:call-1',
  title: 'Send email',
  status: 'pending',
  requiredCount: 1,
  receivedApprovals: 0,
  source: 'agent_tool',
  agentTool: { toolName: 'outlook_send', taskId: 't-1' },
  ...over,
});

describe('requests from agent tool calls', () => {
  it('iterateInbox follows nextCursor and sends limit', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      return url.includes('cursor=c2')
        ? json({ items: [agentToolItem({ requestId: 'ap-2' })] })
        : json({ items: [agentToolItem()], nextCursor: 'c2' });
    });
    const ids: string[] = [];
    for await (const item of requestsWith(fetchMock).iterateInbox({ limit: 1 })) {
      ids.push(item.requestId);
    }
    expect(ids).toEqual(['ap-1', 'ap-2']);
    expect(urls[0]).toContain('limit=1');
    expect(urls[0]).toContain('status=pending');
  });

  it('isAgentToolRequest tells agent tool calls from workflow steps', () => {
    expect(isAgentToolRequest(agentToolItem() as never)).toBe(true);
    expect(isAgentToolRequest({ source: 'workflow' })).toBe(false);
  });

  it('respond decides an agent tool request on the requests route', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://lunnoa.example/api/requests/ap-1/respond');
      expect(JSON.parse(String(init?.body))).toEqual({ decision: 'approved', comment: 'ok' });
      return json({ terminal: true, canDecide: false, executionId: null, nodeId: 'tool:call-1', approval: {} });
    });
    const result = await requestsWith(fetchMock).respond('ap-1', { decision: 'approved', comment: 'ok' });
    expect(result).toMatchObject({ terminal: true });
  });

  it('attestation reads the audit export', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://lunnoa.example/api/requests/ap-1/attestation');
      return json({ kind: 'approval-attestation', requestId: 'ap-1', requestHash: 'h', decisions: [] });
    });
    const att = await requestsWith(fetchMock).attestation('ap-1');
    expect(att.requestHash).toBe('h');
  });

  it('waitForResponse waits for the approved tool to run when asked', async () => {
    const states = [
      agentToolItem(),
      agentToolItem({ status: 'approved' }),
      agentToolItem({
        status: 'approved',
        agentTool: { toolName: 'outlook_send', executedAt: '2026-12-13T10:00:00Z', result: { ok: true } },
      }),
    ];
    let call = 0;
    const fetchMock = vi.fn(async () => json(states[Math.min(call++, states.length - 1)]));
    const item = await requestsWith(fetchMock).waitForResponse('ap-1', {
      intervalMs: 1,
      untilToolExecuted: true,
    });
    expect(call).toBe(3);
    expect(item.agentTool?.result).toEqual({ ok: true });
  });

  it('waitForResponse returns a rejection at once and times out on open requests', async () => {
    const rejected = vi.fn(async () => json(agentToolItem({ status: 'rejected' })));
    expect((await requestsWith(rejected).waitForResponse('ap-1', { intervalMs: 1 })).status).toBe(
      'rejected',
    );
    const open = vi.fn(async () => json(agentToolItem()));
    await expect(
      requestsWith(open).waitForResponse('ap-1', { intervalMs: 250, timeoutMs: 10 }),
    ).rejects.toThrow(/still pending/);
  });
});

describe('getToolApprovalRequests', () => {
  it('finds held tool calls in assistant messages', () => {
    const messages = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Send it' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          {
            type: 'tool-outlook_send',
            toolCallId: 'call-1',
            state: 'output-available',
            input: { to: 'ops@bank.example' },
            output: { status: 'pending_approval', requestId: 'ap-1', message: 'Waiting' },
          },
          {
            type: 'dynamic-tool',
            toolName: 'mcp_delete',
            toolCallId: 'call-2',
            state: 'output-available',
            input: {},
            // Saved before requests were unified: the id is under `approvalId`.
            output: { status: 'pending_approval', approvalId: 'ap-2' },
          },
          {
            type: 'tool-search',
            toolCallId: 'call-3',
            state: 'output-available',
            output: { hits: 3 },
          },
        ],
      },
    ] as unknown as UIMessage[];
    expect(getToolApprovalRequests(messages)).toEqual([
      {
        requestId: 'ap-1',
        toolCallId: 'call-1',
        toolName: 'outlook_send',
        messageId: 'a1',
        input: { to: 'ops@bank.example' },
        message: 'Waiting',
      },
      {
        requestId: 'ap-2',
        toolCallId: 'call-2',
        toolName: 'mcp_delete',
        messageId: 'a1',
        input: {},
        message: undefined,
      },
    ]);
  });
});

describe('pendingRequestIdOf', () => {
  it('reads the request id only from a held output', () => {
    expect(pendingRequestIdOf({ status: 'pending_approval', requestId: 'rq-1' })).toBe('rq-1');
    expect(pendingRequestIdOf({ status: 'pending_approval', approvalId: 'rq-0' })).toBe('rq-0');
    expect(pendingRequestIdOf({ status: 'done', requestId: 'rq-1' })).toBeUndefined();
    expect(pendingRequestIdOf(null)).toBeUndefined();
  });
});

describe('agent toolApprovalPolicy', () => {
  it('defineAgent toolApprovals becomes settings.toolApprovalPolicy, enabled by default', () => {
    const upsert = agentDefinitionToUpsert(
      defineAgent({
        slug: 'ssi',
        model: 'gpt-x',
        instructions: 'Manage SSIs',
        toolApprovals: { kinds: ['send', 'delete'], roleIds: ['ops-lead'] },
      }),
    );
    expect(upsert.settings).toEqual({
      toolApprovalPolicy: { enabled: true, kinds: ['send', 'delete'], roleIds: ['ops-lead'] },
    });
  });

  it('null turns approvals off; absent leaves them unchanged', () => {
    const off = agentDefinitionToUpsert(
      defineAgent({ slug: 'a', model: 'm', instructions: 'i', toolApprovals: null }),
    );
    expect(off.settings).toEqual({ toolApprovalPolicy: null });
    const untouched = agentDefinitionToUpsert(
      defineAgent({ slug: 'a', model: 'm', instructions: 'i' }),
    );
    expect(untouched.settings).toBeUndefined();
  });

  it('agent files pass toolApprovalPolicy through as settings', () => {
    const upsert = agentDefinitionToUpsert(
      defineAgent({
        slug: 'ssi',
        name: 'SSI agent',
        instructions: 'Manage SSIs',
        settings: { toolApprovalPolicy: { enabled: true, requiredCount: 2 } },
      } as never),
    );
    expect(upsert.settings?.toolApprovalPolicy).toEqual({ enabled: true, requiredCount: 2 });
  });
});
