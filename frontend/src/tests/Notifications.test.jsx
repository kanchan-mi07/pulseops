// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import { api } from '../api/client.js';
import { Notifications } from '../pages/Notifications.jsx';

vi.mock('../api/client.js', () => ({ api: { get: vi.fn(), patch: vi.fn() }, message: () => 'Unable to load' }));

test('marking a notification as read updates the inbox and refreshes the navigation count', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onRead = vi.fn();
  let read = false;
  api.get.mockImplementation(async () => ({ data: { data: { unreadCount: read ? 0 : 1,
    items: [{ id: 'n1', type: 'incident_assigned', title: 'Service outage', incidentId: 'i1',
      createdAt: '2026-12-13T00:00:00Z', readAt: read ? '2026-12-13T00:05:00Z' : null }], totalPages: 1 } } }));
  api.patch.mockImplementation(async () => { read = true; return { data: { data: {} } }; });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => root.render(<MemoryRouter><Notifications org={{ id: 'o1' }} revision={0} onRead={onRead} /></MemoryRouter>));
    expect(host.textContent).toContain('1 unread');
    expect(host.querySelector('a').getAttribute('href')).toBe('/app/incidents/i1');
    const button = [...host.querySelectorAll('button')].find(button => button.textContent === 'Mark as read');
    await act(async () => button.click());
    expect(api.patch).toHaveBeenCalledWith('/organizations/o1/notifications/n1/read');
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('0 unread');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

test.each([[2, 'All notifications marked as read.'], [0, 'No unread notifications to mark.']])(
  'mark all handles an inbox with %i unread notifications', async (unreadCount, feedback) => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    let unread = unreadCount;
    api.get.mockImplementation(async () => ({ data: { data: { unreadCount: unread, items: [], totalPages: 0 } } }));
    api.patch.mockImplementation(async () => {
      unread = 0;
      return { data: { data: { updated: unreadCount } } };
    });
    const onRead = vi.fn();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => root.render(<MemoryRouter><Notifications org={{ id: 'o1' }} revision={0} onRead={onRead} /></MemoryRouter>));
      const button = [...host.querySelectorAll('button')].find(item => item.textContent === 'Mark all as read');
      expect(button.disabled).toBe(false);
      await act(async () => button.click());
      expect(api.patch).toHaveBeenLastCalledWith('/organizations/o1/notifications/read-all');
      expect(host.textContent).toContain(feedback);
      expect(host.textContent).toContain('0 unread');
      expect(onRead).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    }
  },
);
