// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { api } from '../api/client.js';
import { IncidentAssistant } from '../components/IncidentAssistant.jsx';

vi.mock('../api/client.js', () => ({ api: { post: vi.fn() }, message: () => 'Unavailable' }));

test('requires explicit generation and renders the selected task response as text', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => root.render(<IncidentAssistant path="/incidents/i1" available={false} />));
    expect(host.textContent).toContain('Configure Gemini');
    expect(host.querySelector('button')).toBeNull();
    await act(async () => root.render(<IncidentAssistant path="/incidents/i1" available />));
    expect(api.post).not.toHaveBeenCalled();
    api.post.mockResolvedValue({ data: { data: { action: 'prevention', text: '<b>Review health checks</b>' } } });
    host.querySelector('select').value = 'prevention';
    await act(async () => host.querySelector('button').click());
    expect(api.post).toHaveBeenCalledWith('/incidents/i1/assistant', { action: 'prevention' }, { timeout: 35000 });
    expect(host.textContent).toContain('<b>Review health checks</b>');
    expect(host.querySelector('b')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
