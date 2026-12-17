// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { IncidentFields, incidentInput } from '../components/IncidentFields.jsx';

let host;
let root;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});

test('incident forms list eligible assignees and prepare typed API fields', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const members = [
    { id: 'm1', role: 'Developer', user: { id: 'd1', name: 'Taylor' } },
    { id: 'm2', role: 'Viewer', user: { id: 'v1', name: 'Morgan' } },
  ];
  await act(async () => root.render(<form><IncidentFields members={members} /></form>));
  const form = host.querySelector('form');
  const assignee = form.elements.assigneeId;
  expect(Array.from(assignee.options).map(option => option.value)).toEqual(['', 'd1']);
  form.elements.title.value = 'Delay in worker';
  form.elements.description.value = 'Queue growth since rollout';
  form.elements.tags.value = 'workers,  latency, ';
  assignee.value = 'd1';
  const payload = incidentInput(Object.fromEntries(new FormData(form)));
  expect(payload).toMatchObject({ severity: 'Medium', priority: 3, tags: ['workers', 'latency'], assigneeId: 'd1' });
  expect(payload).not.toHaveProperty('status');
  expect(incidentInput({ priority: '1', tags: '', assigneeId: '' }, { assigneeId: 'd1' }).assigneeId).toBeNull();
});
