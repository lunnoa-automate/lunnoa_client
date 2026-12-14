import type { UIMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';

import { HttpClient } from '../src/core/http';
import { defineAction, defineAgent } from '../src/define';
import { agentDefinitionToUpsert } from '../src/resources/agents';
import {
  ApprovalsResource,
  isAgentToolApproval,
} from '../src/resources/approvals';
import { getToolApprovalRequests } from '../src/streaming/tool-approvals';
import { FAKE_API_KEY } from './fixtures';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

function approvalsWith(fetchMock: typeof fetch) {
  return new ApprovalsResource(
    new HttpClient({ baseUrl: 'https://lunnoa.example', apiKey: FAKE_API_KEY, fetch: fetchMock }),
  );
}

const agentToolItem = (over: Record<string, unknown> = {}) => ({
  approvalId: 'ap-1',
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

describe('approvals for agent tool calls', () => {
  it('iterateInbox follows nextCursor and sends limit', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      return url.includes('cursor=c2')
        ? json({ items: [agentToolItem({ approvalId: 'ap-2' })] })
        : json({ items: [agentToolItem()], nextCursor: 'c2' });
    });
    const ids: string[] = [];
    for await (const item of approvalsWith(fetchMock).iterateInbox({ limit: 1 })) {
      ids.push(item.approvalId);
    }
    expect(ids).toEqual(['ap-1', 'ap-2']);
    expect(urls[0]).toContain('limit=1');
    expect(urls[0]).toContain('status=pending');
  });

  it('isAgentToolApproval tells agent cases from workflow steps', () => {
    expect(isAgentToolApproval(agentToolItem() as never)).toBe(true);
    expect(isAgentToolApproval({ source: 'workflow' })).toBe(false);
    expect(isAgentToolApproval({})).toBe(false);
  });

  it('attestation reads the audit export', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://lunnoa.example/api/approvals/ap-1/attestation');
      return json({ kind: 'approval-attestation', approvalId: 'ap-1', requestHash: 'h', decisions: [] });
    });
    const att = await approvalsWith(fetchMock).attestation('ap-1');
    expect(att.requestHash).toBe('h');
  });

  it('waitForDecision waits for the approved tool to run when asked', async () => {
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
    const item = await approvalsWith(fetchMock).waitForDecision('ap-1', {
      intervalMs: 1,
      untilToolExecuted: true,
    });
    expect(call).toBe(3);
    expect(item.agentTool?.result).toEqual({ ok: true });
  });

  it('waitForDecision returns a rejection at once and times out on open cases', async () => {
    const rejected = vi.fn(async () => json(agentToolItem({ status: 'rejected' })));
    expect((await approvalsWith(rejected).waitForDecision('ap-1', { intervalMs: 1 })).status).toBe(
      'rejected',
    );
    const open = vi.fn(async () => json(agentToolItem()));
    await expect(
      approvalsWith(open).waitForDecision('ap-1', { intervalMs: 250, timeoutMs: 10 }),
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
            output: { status: 'pending_approval', approvalId: 'ap-1', message: 'Waiting' },
          },
          {
            type: 'dynamic-tool',
            toolName: 'mcp_delete',
            toolCallId: 'call-2',
            state: 'output-available',
            input: {},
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
        approvalId: 'ap-1',
        toolCallId: 'call-1',
        toolName: 'outlook_send',
        messageId: 'a1',
        input: { to: 'ops@bank.example' },
        message: 'Waiting',
      },
      {
        approvalId: 'ap-2',
        toolCallId: 'call-2',
        toolName: 'mcp_delete',
        messageId: 'a1',
        input: {},
        message: undefined,
      },
    ]);
  });
});

describe('agent tool approvals', () => {
  it('defineAgent toolApprovals becomes settings.toolApprovalPolicy as given', () => {
    const upsert = agentDefinitionToUpsert(
      defineAgent({
        slug: 'ssi',
        model: 'gpt-x',
        instructions: 'Manage SSIs',
        toolApprovals: { roleIds: ['ops-lead'], requiredCount: 2 },
      }),
    );
    expect(upsert.settings).toEqual({
      toolApprovalPolicy: { roleIds: ['ops-lead'], requiredCount: 2 },
    });
  });

  it('null clears the approvers; absent leaves them unchanged', () => {
    const cleared = agentDefinitionToUpsert(
      defineAgent({ slug: 'a', model: 'm', instructions: 'i', toolApprovals: null }),
    );
    expect(cleared.settings).toEqual({ toolApprovalPolicy: null });
    const untouched = agentDefinitionToUpsert(
      defineAgent({ slug: 'a', model: 'm', instructions: 'i' }),
    );
    expect(untouched.settings).toBeUndefined();
  });

  it('defineAction requireApproval is sent on that tool only', () => {
    const upsert = agentDefinitionToUpsert(
      defineAgent({
        slug: 'ssi',
        model: 'gpt-x',
        instructions: 'Manage SSIs',
        tools: [
          defineAction({ id: 'gmail_action_send-email', requireApproval: true }),
          defineAction({ id: 'gmail_action_search-emails' }),
        ],
      }),
    );
    expect(upsert.tools?.[0]).toMatchObject({
      actionId: 'gmail_action_send-email',
      requireApproval: true,
    });
    expect(upsert.tools?.[1]).not.toHaveProperty('requireApproval');
  });

  it('agent files pass tool requireApproval and toolApprovalPolicy through', () => {
    const upsert = agentDefinitionToUpsert({
      slug: 'ssi',
      name: 'SSI agent',
      instructions: 'Manage SSIs',
      tools: [
        {
          key: 'send',
          id: 'gmail_action_send-email',
          name: 'Send',
          input: {},
          requireApproval: true,
        },
        { key: 'search', id: 'gmail_action_search-emails', name: 'Search', input: {} },
      ],
      settings: { toolApprovalPolicy: { requiredCount: 2 } },
    } as never);
    expect(upsert.settings?.toolApprovalPolicy).toEqual({ requiredCount: 2 });
    expect(upsert.tools?.[0]).toMatchObject({ key: 'send', requireApproval: true });
    expect(upsert.tools?.[1]).not.toHaveProperty('requireApproval');
  });
});
