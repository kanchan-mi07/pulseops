// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { api } from '../api/client.js';
import { Team } from '../pages/Workspace.jsx';

vi.mock('../api/client.js', () => ({
  api: { get: vi.fn(), patch: vi.fn() }, getAccessToken: vi.fn(), refreshSession: vi.fn(),
  setAccessToken: vi.fn(), message: () => 'Could not update role.',
}));

test('saving a team role updates the displayed role and confirms the save', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockResolvedValue({ data: { data: [{ id: 'member-id', role: 'Viewer',
    user: { id: 'user-id', name: 'Taylor', email: 'taylor@example.test' } }] } });
  api.patch.mockResolvedValue({ status: 204 });
  try {
    await act(async () => root.render(<Team org={{ id: 'org-id', role: 'Owner' }}
      reloadOrganizations={vi.fn()} collaboration={{ status: 'live', onlineUserIds: [] }} />));
    const row = host.querySelector('.member');
    row.querySelector('select').value = 'Developer';
    await act(async () => row.querySelector('button[type="submit"]').click());
    expect(api.patch).toHaveBeenCalledWith('/organizations/org-id/members/member-id', { role: 'Developer' });
    expect(row.querySelector('.role-badge').textContent).toBe('Developer');
    expect(host.querySelector('.action-feedback').textContent).toContain('role was updated to Developer');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
