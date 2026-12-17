// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useCollaboration } from '../hooks/useCollaboration.js';

const mock = vi.hoisted(() => {
  const listeners = new Map();
  const client = {
    connected: false,
    handlers: listeners,
    emit: vi.fn((event, payload, reply) => reply?.(null, { ok: true })),
    timeout: () => client,
    volatile: { emit: vi.fn() },
    on: (event, listener) => listeners.set(event, listener),
    connect: () => { client.connected = true; listeners.get('connect')?.(); },
    disconnect: () => { client.connected = false; },
    removeAllListeners: () => listeners.clear(),
  };
  return { client, factory: vi.fn(() => client) };
});
vi.mock('socket.io-client', () => ({ io: mock.factory }));
vi.mock('../api/client.js', () => ({ getAccessToken: () => 'test-token', refreshSession: vi.fn() }));

let root;
let host;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  vi.clearAllMocks();
});

test('starts with empty presence while organizations are loading', async () => {
  let observed;
  function Probe() {
    observed = useCollaboration({ userId: 'u1' });
    return <span>{observed.status}</span>;
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => root.render(<Probe />));
  expect(observed.onlineUserIds).toEqual([]);
  expect(observed.notice).toBeNull();
  expect(mock.client.emit).toHaveBeenCalledWith('workspace:leave');
});

test('watches workspace changes and accepts live events only for the active organization and incident', async () => {
  const reloadOrganizations = vi.fn();
  let observed;
  function Probe({ incidentId }) {
    observed = useCollaboration({ userId: 'u1', organizationId: 'orgA', incidentId, reloadOrganizations });
    return <span>{observed.status}</span>;
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => root.render(<Probe incidentId="incA" />));
  expect(host.textContent).toBe('live');
  expect(mock.client.emit).toHaveBeenCalledWith('workspace:watch', { organizationId: 'orgA', incidentId: 'incA' }, expect.any(Function));
  mock.factory.mock.calls[0][0].auth(auth => expect(auth.token).toBe('test-token'));

  const initialRevision = observed.detailRevision;
  await act(async () => {
    mock.client.handlers.get('incident:changed')({ organizationId: 'orgB', incidentId: 'incA' });
    mock.client.handlers.get('typing:changed')({ organizationId: 'orgA', incidentId: 'incB', userId: 'u2', active: true });
    mock.client.handlers.get('notification:assignment')({ organizationId: 'orgB', title: 'Other incident' });
  });
  expect(observed.detailRevision).toBe(initialRevision);
  expect(observed.typingUserIds).toEqual([]);
  expect(observed.notice).toBeNull();

  await act(async () => {
    mock.client.handlers.get('incident:changed')({ organizationId: 'orgA', incidentId: 'incA' });
    mock.client.handlers.get('typing:changed')({
      organizationId: 'orgA', incidentId: 'incA', userId: 'u2', connectionId: 'tab1', active: true,
    });
    mock.client.handlers.get('presence:changed')({ organizationId: 'orgA', onlineUserIds: ['u1', 'u2'] });
  });
  expect(observed.detailRevision).toBe(initialRevision + 1);
  expect(observed.typingUserIds).toEqual(['u2']);
  expect(observed.onlineUserIds).toEqual(['u1', 'u2']);

  await act(async () => root.render(<Probe incidentId="incB" />));
  expect(observed.typingUserIds).toEqual([]);
  expect(mock.client.emit).toHaveBeenLastCalledWith('workspace:watch',
    { organizationId: 'orgA', incidentId: 'incB' }, expect.any(Function));
});
