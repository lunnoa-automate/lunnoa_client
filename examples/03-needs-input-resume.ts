/**
 * Resume a NEEDS_INPUT execution by answering its Request step (input or approval).
 *
 * A workflow can pause and wait for human input (the pause-for-user-input
 * pattern). A custom UI renders a form for the waiting step and submits the
 * values through the SDK to resume the run.
 *
 * Run with:
 *   LUNNOA_URL=... LUNNOA_API_KEY=lna_... EXECUTION_ID=... npx tsx examples/03-needs-input-resume.ts
 */
import { LunnoaClient } from '@lunnoa/client';

const lunnoa = new LunnoaClient({
  baseUrl: process.env.LUNNOA_URL!,
  apiKey: process.env.LUNNOA_API_KEY!,
});

async function main() {
  const executionId = process.env.EXECUTION_ID!;

  // 1. Read the execution with the executionPath expansion — the ordered,
  //    business-readable step list (labels, per-step status, timings).
  const execution = await lunnoa.executions.get(executionId, {
    expansion: ['status', 'executionPath'],
  });

  // 2. Find the step waiting for input.
  const waitingStep = (execution.executionPath ?? []).find(
    (step) => step.status === 'NEEDS_INPUT',
  );
  if (!waitingStep) {
    console.log('No step is waiting for input.');
    return;
  }
  console.log(`Step "${waitingStep.label}" (node ${waitingStep.nodeId}) needs input.`);

  // 3. Read the request of that step: its type and, for input, its fields.
  const request = await lunnoa.requests.forNode(executionId, waitingStep.nodeId);

  // 4. Answer it. An input request takes values keyed by field id; an
  //    approval takes a decision.
  if (request.type === 'input') {
    const values = Object.fromEntries(
      (request.fields ?? []).map((field) => [field.id, 'example']),
    );
    await lunnoa.requests.respondForNode(executionId, waitingStep.nodeId, { values });
  } else {
    await lunnoa.requests.respondForNode(executionId, waitingStep.nodeId, {
      decision: 'approved',
      comment: 'Looks good, release the payment.',
    });
  }
  console.log('Response sent; execution resumes asynchronously.');

  // 5. Wait for the run to complete.
  const finished = await lunnoa.executions.waitUntilFinished(executionId);
  console.log('Final status:', finished.status);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
