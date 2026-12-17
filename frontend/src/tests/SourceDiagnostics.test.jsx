// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { api } from '../api/client.js';
import { SourceDiagnostics } from '../components/SourceDiagnostics.jsx';

vi.mock('../api/client.js', () => ({ api: { post: vi.fn() }, message: () => 'Request failed' }));

test('shows a stack location and requires review and a syntax check before downloading an AI edit', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const button = label => [...host.querySelectorAll('button')].find(item => item.textContent === label);
  const original = 'const count = ;';
  const replacement = 'const count = 0;';
  api.post.mockImplementation(async url => ({ data: { data: url.endsWith('/fix') ?
    { summary: 'Add a starting value.', patch: { search: original, replacement, start: 0 } } :
    { syntaxError: null, frames: [], excerpt: [], lineCount: 1 } } }));
  try {
    await act(async () => root.render(<SourceDiagnostics path="/incidents/i1" locations={[{ file: 'src/index.js', line: 1, column: 15 }]} assistantAvailable />));
    expect(host.textContent).toContain('src/index.js:1:15');
    const input = host.querySelector('input');
    Object.defineProperty(input, 'files', { value: [{
      name: 'index.js', size: original.length, arrayBuffer: async () => new TextEncoder().encode(original).buffer,
    }] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => button('Generate fix with Gemini').click());
    expect(host.querySelector('textarea').value).toBe(original);
    await act(async () => button('Apply to draft').click());
    expect(host.querySelector('textarea').value).toBe(replacement);
    expect(button('Download checked draft').disabled).toBe(true);
    await act(async () => button('Check source').click());
    expect(api.post).toHaveBeenLastCalledWith('/incidents/i1/source/check', { filename: 'index.js', source: replacement }, { timeout: 35000 });
    expect(button('Download checked draft').disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
