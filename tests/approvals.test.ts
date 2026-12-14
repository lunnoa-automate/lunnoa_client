import { describe, expect, it, vi } from 'vitest';

import { HttpClient } from '../src/core/http';
import { defineRequestApproval } from '../src/define';
import { ApprovalsResource } from '../src/resources/approvals';
import { FAKE_API_KEY } from './fixtures';

function approvalsWith(fetchMock: typeof fetch) {
  return new ApprovalsResource(
    new HttpClient({ baseUrl: 'https://lunnoa.example', apiKey: FAKE_API_KEY, fetch: fetchMock }),
  );
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('approvals', () => {
  it('get reads one approval with its request snapshot', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://lunnoa.example/api/approvals/ap-1');
      return json({
        approvalId: 'ap-1',
        request: { v: 1, requestedAt: '2026-12-11T09:14:00.000Z', description: 'IBAN change' },
      });
    });
    const item = await approvalsWith(fetchMock).get('ap-1');
    expect(item.request?.description).toBe('IBAN change');
  });

  it('decide posts the decision', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://lunnoa.example/api/approvals/ap-1/decide');
      expect(JSON.parse(String(init?.body))).toEqual({
        decision: 'rejected',
        comment: 'IBAN does not match',
      });
      return json({ terminal: true, canDecide: false, executionId: 'ex', nodeId: 'n', approval: {} });
    });
    const result = await approvalsWith(fetchMock).decide('ap-1', {
      decision: 'rejected',
      comment: 'IBAN does not match',
    });
    expect(result.terminal).toBe(true);
  });
});

describe('defineRequestApproval', () => {
  it('maps typed inputs to the step input keys', () => {
    const action = defineRequestApproval({
      title: 'SSI change',
      description: 'Beneficiary bank changed.',
      before: { iban: 'CH01' },
      after: { iban: 'CH02' },
      fieldLabels: { iban: 'IBAN' },
      approverRoleIds: ['Operations Lead'],
      requesterMayNotApprove: false,
    });
    expect(action.id).toBe('flow-control_action_request-approval');
    expect(action.input).toEqual({
      title: 'SSI change',
      instructions: 'Beneficiary bank changed.',
      before: { iban: 'CH01' },
      after: { iban: 'CH02' },
      fieldLabels: { iban: 'IBAN' },
      approverRoleIds: ['Operations Lead'],
      requesterMayNotApprove: 'false',
    });
  });

  it('leaves four-eyes to the step default when not set', () => {
    const action = defineRequestApproval({ title: 'Send newsletter?' });
    expect(action.input).toEqual({ title: 'Send newsletter?' });
  });

  it('requires a title', () => {
    expect(() => defineRequestApproval({ title: ' ' })).toThrow(/title/);
  });
});
