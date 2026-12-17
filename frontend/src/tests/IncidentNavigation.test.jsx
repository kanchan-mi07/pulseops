// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import { api } from '../api/client.js';
import { IncidentList, NewIncident } from '../pages/Incidents.jsx';

vi.mock('../api/client.js', () => ({ api: { get: vi.fn(), post: vi.fn() }, message: () => 'Request failed' }));
const org = { id: 'org1', role: 'Owner', name: 'Example Workspace' };

test('filtered empty results can be cleared and the full list is fetched', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockImplementation(async path => ({ data: { data: path.endsWith('/members') ? [] :
    { total: 0, items: [], page: 1, totalPages: 0 } } }));
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/app/incidents?severity=Critical&status=Open']}>
      <IncidentList org={org} collaboration={{ listRevision: 0 }} />
    </MemoryRouter>));
    expect(host.textContent).toContain('No incidents match these filters.');
    expect([...host.querySelector('.incident-filter-actions').querySelectorAll('button')].map(node => node.textContent)).toEqual(['Apply', 'Clear']);
    await act(async () => host.querySelector('.incident-filter-actions button[type="button"]').click());
    expect(api.get).toHaveBeenCalledWith('/organizations/org1/incidents', expect.anything());
    expect(host.textContent).toContain('Example Workspace has no incidents yet.');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

test('a successfully created incident opens its source diagnostics directly', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockResolvedValue({ data: { data: [] } });
  api.post.mockResolvedValue({ data: { data: { id: 'created-id' } } });
  function Destination() { const location = useLocation(); return <p>{location.pathname + location.hash}</p>; }
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/app/incidents/new']}><Routes>
      <Route path="/app/incidents/new" element={<NewIncident org={org} />} />
      <Route path="/app/incidents/:id" element={<Destination />} />
    </Routes></MemoryRouter>));
    host.querySelector('input[name="title"]').value = 'Example incident';
    host.querySelector('textarea[name="description"]').value = 'Example description';
    await act(async () => host.querySelector('button[type="submit"]').click());
    expect(api.post).toHaveBeenCalledWith('/organizations/org1/incidents', expect.objectContaining({ title: 'Example incident' }));
    expect(host.textContent).toBe('/app/incidents/created-id#source-diagnostics');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
