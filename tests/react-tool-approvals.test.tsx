/** @vitest-environment jsdom */
import { renderHook, waitFor } from '@testing-library/react';
import type { UIMessage } from 'ai';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createBrowserClient, createMemoryTokenStore } from '../src';
import { LunnoaAuthProvider, useRequests, useToolApprovals } from '../src/react';
import { FAKE_JWT } from './fixtures';

function setup(handler: (url: string) => Response) {
  const fetchImpl = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.includes('/api/users/me')) {
      return Response.json({ id: 'u1', email: 'ada@example.com', name: 'Ada' });
    }
    return handler(url);
  });
  const client = createBrowserClient({
    baseUrl: 'https://lunnoa.example',
    tokenStore: createMemoryTokenStore({ accessToken: FAKE_JWT }),
    fetch: fetchImpl as typeof fetch,
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(LunnoaAuthProvider, { client, children });
  return { fetchImpl, wrapper };
}

const messages = [
  {
    id: 'a1',
    role: 'assistant',
    parts: [
      {
        type: 'tool-outlook_send',
        toolCallId: 'call-1',
        state: 'output-available',
        input: { to: 'ops@bank.example' },
        output: { status: 'pending_approval', requestId: 'ap-1' },
      },
    ],
  },
] as unknown as UIMessage[];

describe('useToolApprovals', () => {
  it('polls an open request until the approved tool has run, then stops', async () => {
    let gets = 0;
    const { fetchImpl, wrapper } = setup((url) => {
      expect(url).toContain('/api/requests/ap-1');
      gets += 1;
      const executed = gets >= 2;
      return Response.json({
        requestId: 'ap-1',
        type: 'approval',
        executionId: null,
        nodeId: 'tool:call-1',
        title: 'Send email',
        status: executed ? 'approved' : 'pending',
        source: 'agent_tool',
        agentTool: executed
          ? { toolName: 'outlook_send', executedAt: '2026-12-13T10:00:00Z', result: { sent: true } }
          : { toolName: 'outlook_send' },
      });
    });

    const { result } = renderHook(() => useToolApprovals(messages, { pollIntervalMs: 20 }), {
      wrapper,
    });
    expect(result.current.pending).toHaveLength(1);
    await waitFor(() => expect(result.current.approvals[0]?.settled).toBe(true));
    expect(result.current.approvals[0]).toMatchObject({
      status: 'approved',
      result: { sent: true },
      toolName: 'outlook_send',
    });
    expect(result.current.pending).toHaveLength(0);
    const callsAfterSettle = fetchImpl.mock.calls.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(fetchImpl.mock.calls.length).toBe(callsAfterSettle);
  });
});

describe('useRequests source filter', () => {
  it('keeps only agent tool requests', async () => {
    const { wrapper } = setup(() =>
      Response.json({
        items: [
          { requestId: 'wf', type: 'approval', executionId: 'ex', nodeId: 'n', title: 'Step', status: 'pending', source: 'workflow' },
          { requestId: 'tool', type: 'approval', executionId: null, nodeId: 'tool:c', title: 'Tool', status: 'pending', source: 'agent_tool' },
        ],
      }),
    );
    const { result } = renderHook(() => useRequests({ source: 'agent_tool' }), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.items.map((i) => i.requestId)).toEqual(['tool']);
  });
});
