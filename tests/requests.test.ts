import { describe, expect, it, vi } from 'vitest';

import { HttpClient } from '../src/core/http';
import { defineAction, defineRequest, defineWorkflow } from '../src/define';
import { RequestsResource, isTerminalRequestStatus } from '../src/resources/requests';
import { FAKE_API_KEY } from './fixtures';

function requestsWith(fetchMock: typeof fetch) {
  return new RequestsResource(
    new HttpClient({ baseUrl: 'https://lunnoa.example', apiKey: FAKE_API_KEY, fetch: fetchMock }),
  );
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('requests resource', () => {
  it('reads the inbox from the requests route', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://lunnoa.example/api/requests/inbox?status=pending');
      return json({ items: [{ requestId: 'rq-1', type: 'input' }] });
    });
    const page = await requestsWith(fetchMock).inbox();
    expect(page.items[0].type).toBe('input');
  });

  it('answers an input request with values', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://lunnoa.example/api/requests/rq-1/respond');
      expect(JSON.parse(String(init?.body))).toEqual({ values: { iban: 'CH93' } });
      return json({});
    });
    await requestsWith(fetchMock).respond('rq-1', { values: { iban: 'CH93' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('answers the request of a waiting step', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://lunnoa.example/api/executions/ex/nodes/n/requests');
      return json({});
    });
    await requestsWith(fetchMock).respondForNode('ex', 'n', { decision: 'approved' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('get reads one request with its approval snapshot', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://lunnoa.example/api/requests/ap-1');
      return json({
        requestId: 'ap-1',
        type: 'approval',
        request: { v: 1, requestedAt: '2026-12-11T09:14:00.000Z', description: 'IBAN change' },
      });
    });
    const item = await requestsWith(fetchMock).get('ap-1');
    expect(item.request?.description).toBe('IBAN change');
  });

  it('answers an approval by id with a decision', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://lunnoa.example/api/requests/ap-1/respond');
      expect(JSON.parse(String(init?.body))).toEqual({
        decision: 'rejected',
        comment: 'IBAN does not match',
      });
      return json({ terminal: true, canDecide: false, executionId: 'ex', nodeId: 'n', approval: {} });
    });
    const result = await requestsWith(fetchMock).respond('ap-1', {
      decision: 'rejected',
      comment: 'IBAN does not match',
    });
    expect(result).toMatchObject({ terminal: true });
  });

  it('waits until an input request is submitted', async () => {
    const statuses = ['pending', 'submitted'];
    const fetchMock = vi.fn(async () =>
      json({ requestId: 'rq-1', status: statuses.shift(), response: { iban: 'CH93' } }),
    );
    const item = await requestsWith(fetchMock).waitForResponse('rq-1', { intervalMs: 250 });
    expect(item.status).toBe('submitted');
    expect(isTerminalRequestStatus('submitted')).toBe(true);
    expect(isTerminalRequestStatus('pending')).toBe(false);
  });
});

describe('defineRequest', () => {
  it('maps an input request to the form and external emails', () => {
    const action = defineRequest({
      type: 'input',
      title: 'Contract details',
      description: 'Please fill in',
      fields: [{ id: 'iban', label: 'IBAN', required: true }],
      externalEmails: ['client@example.com'],
    });
    expect(action.id).toBe('flow-control_action_request');
    expect(action.input).toEqual({
      type: 'input',
      title: 'Contract details',
      instructions: 'Please fill in',
      externalEmails: ['client@example.com'],
      customInputConfigValues: [{ id: 'iban', label: 'IBAN', required: true }],
    });
  });

  it('maps an approval request like Request Approval', () => {
    const action = defineRequest.approval({
      title: 'Release payment',
      roleIds: ['Finance'],
      requesterMayNotApprove: false,
    });
    expect(action.input).toMatchObject({
      type: 'approval',
      title: 'Release payment',
      roleIds: ['Finance'],
      requesterMayNotApprove: 'false',
    });
  });

  it('maps approval details and four-eyes to the step input keys', () => {
    const action = defineRequest({
      type: 'approval',
      title: 'SSI change',
      description: 'Beneficiary bank changed.',
      before: { iban: 'CH01' },
      after: { iban: 'CH02' },
      fieldLabels: { iban: 'IBAN' },
      roleIds: ['Operations Lead'],
      requesterMayNotApprove: false,
    });
    expect(action.input).toEqual({
      type: 'approval',
      title: 'SSI change',
      instructions: 'Beneficiary bank changed.',
      before: { iban: 'CH01' },
      after: { iban: 'CH02' },
      fieldLabels: { iban: 'IBAN' },
      roleIds: ['Operations Lead'],
      requesterMayNotApprove: 'false',
    });
    expect(() => defineRequest({ type: 'approval', title: ' ' })).toThrow(/title/);
  });

  it('allows an input request without fields (pause) and rejects a repeated field id', () => {
    const pause = defineRequest.pause({ title: 'Continue when ready' });
    expect((pause as any).input).toMatchObject({ type: 'input', customInputConfigValues: [] });
    expect(() =>
      defineRequest.input({ title: 'x', fields: [{ id: 'a' }, { id: 'a' }] }),
    ).toThrow(/used twice/);
  });

  it('allows paths on an approval and refuses them on an input', () => {
    const approval = defineRequest.approval({ title: 'Review' });
    const input = defineRequest.input({ title: 'Form', fields: [{ id: 'a' }] });
    const done = defineAction({ id: 'flow-control_action_wait' });
    const make = (use: ReturnType<typeof defineRequest>) =>
      defineWorkflow({
        slug: 'w',
        name: 'w',
        steps: [
          {
            use,
            paths: [
              { label: 'Approved', steps: [{ use: done }] },
              { label: 'Rejected', steps: [{ use: done }] },
            ],
          },
        ],
      });
    expect(() => make(approval)).not.toThrow();
    expect(() => make(input)).toThrow(/continues on one path/);
  });

  it('allows any number of paths on a choice and at most two on an approval', () => {
    const done = defineAction({ id: 'flow-control_action_wait' });
    const make = (use: ReturnType<typeof defineRequest>, count: number) =>
      defineWorkflow({
        slug: 'w',
        name: 'w',
        steps: [
          {
            use,
            paths: Array.from({ length: count }, (_, i) => ({
              label: `Path ${i + 1}`,
              steps: [{ use: done }],
            })),
          },
        ],
      });
    const choice = defineRequest.choice({ title: 'Which route?' });
    expect(() => make(choice, 4)).not.toThrow();
    expect(() => make(defineRequest.approval({ title: 'r' }), 3)).toThrow(/at most two paths/);
  });
});
