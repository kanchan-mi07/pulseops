// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { api } from '../api/client.js';
import { Webhooks } from '../pages/Webhooks.jsx';

vi.mock('../api/client.js', () => ({ api: { get: vi.fn(), post: vi.fn() }, message: () => 'Request failed' }));

test('reveals a new webhook secret once and lets the operator hide it', async () => {
  api.get.mockResolvedValue({ data: { data: [] } });
  api.post.mockResolvedValue({ data: { data: { id: 'hook1', name: 'Monitoring', secret: 'test-secret' } } });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => root.render(<Webhooks org={{ id: 'org1', role: 'Owner' }} />));
    expect(host.querySelector('[aria-label="New webhook credentials"]')).toBeNull();
    host.querySelector('input[name="name"]').value = 'Monitoring';
    await act(async () => host.querySelector('button[type="submit"]').click());
    expect(api.post).toHaveBeenCalledWith('/organizations/org1/webhooks', { name: 'Monitoring' });
    const credentials = host.querySelector('[aria-label="New webhook credentials"]');
    expect([...credentials.querySelectorAll('input')].map(input => input.value)).toEqual([
      'test-secret', window.location.origin + '/api/v1/hooks/org1/hook1',
    ]);
    await act(async () => [...credentials.querySelectorAll('button')].find(button => button.textContent === 'Hide secret').click());
    expect(host.querySelector('[aria-label="New webhook credentials"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
