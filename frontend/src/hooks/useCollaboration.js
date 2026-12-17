import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { getAccessToken, refreshSession } from '../api/client.js';

export function useCollaboration({ userId, organizationId, incidentId, reloadOrganizations }) {
  const connection = useRef(null);
  const current = useRef(null);
  const [status, setStatus] = useState('connecting');
  const [presence, setPresence] = useState(null);
  const [typing, setTyping] = useState({});
  const [notice, setNotice] = useState(null);
  const [listRevision, setListRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const [discussionRevision, setDiscussionRevision] = useState(0);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const retryWatch = useRef(null);

  useEffect(() => {
    current.current = { organizationId, incidentId, reloadOrganizations };
  }, [organizationId, incidentId, reloadOrganizations]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    let refreshed = false;
    let watching = 0;
    const client = io({
      autoConnect: false,
      path: import.meta.env.VITE_SOCKET_PATH || '/socket.io',
      auth: callback => callback({ token: getAccessToken() }),
      timeout: 8000,
    });

    function clearTransient() {
      setPresence(null);
      setTyping({});
    }

    function watch() {
      clearTransient();
      if (!client.connected) { setStatus('connecting'); return; }
      const { organizationId, incidentId } = current.current;
      const attempt = ++watching;
      if (!organizationId) {
        client.emit('workspace:leave');
        setStatus('idle');
        return;
      }
      setStatus('connecting');
      client.timeout(5000).emit('workspace:watch', { organizationId, incidentId }, (error, result) => {
        if (!active || attempt !== watching) return;
        if (error || !result?.ok) { setStatus('offline'); return; }
        setStatus('live');
        setListRevision(value => value + 1);
        setDetailRevision(value => value + 1);
        setDiscussionRevision(value => value + 1);
        setNotificationRevision(value => value + 1);
      });
    }

    async function restoreConnection() {
      if (refreshed) { setStatus('offline'); return; }
      refreshed = true;
      try {
        await refreshSession();
        if (active) client.connect();
      } catch {
        if (active) setStatus('offline');
      }
    }

    client.on('connect', () => { refreshed = false; watch(); });
    client.on('disconnect', reason => {
      watching++;
      clearTransient();
      setStatus('offline');
      if (reason === 'io server disconnect' && active) void restoreConnection();
    });
    client.on('connect_error', error => {
      setStatus('offline');
      if (error.data?.code === 'UNAUTHENTICATED') void restoreConnection();
    });
    client.on('presence:changed', event => {
      if (event.organizationId === current.current.organizationId) setPresence(event);
    });
    client.on('incident:changed', event => {
      if (event.organizationId !== current.current.organizationId) return;
      setListRevision(value => value + 1);
      if (event.incidentId === current.current.incidentId) setDetailRevision(value => value + 1);
    });
    client.on('comment:created', event => {
      if (event.organizationId === current.current.organizationId && event.incidentId === current.current.incidentId) {
        setDiscussionRevision(value => value + 1);
      }
    });
    client.on('typing:changed', event => {
      if (event.organizationId !== current.current.organizationId || event.incidentId !== current.current.incidentId || event.userId === userId) return;
      setTyping(previous => {
        const next = { ...previous };
        if (event.active) next[event.connectionId] = event;
        else delete next[event.connectionId];
        return next;
      });
    });
    client.on('notification:assignment', event => {
      if (event.organizationId === current.current.organizationId) setNotice(event);
    });
    client.on('notification:available', event => {
      if (event.organizationId === current.current.organizationId) setNotificationRevision(value => value + 1);
    });
    client.on('workspace:revoked', event => {
      if (event.organizationId !== current.current.organizationId) return;
      clearTransient();
      setStatus('offline');
      setListRevision(value => value + 1);
      setDetailRevision(value => value + 1);
      void current.current.reloadOrganizations().catch(() => {});
    });
    client.on('workspace:role', event => {
      if (event.organizationId === current.current.organizationId) {
        watch();
        void current.current.reloadOrganizations().catch(() => {});
      }
    });

    connection.current = client;
    retryWatch.current = watch;
    client.connect();
    return () => {
      active = false;
      client.removeAllListeners();
      client.disconnect();
      connection.current = null;
      retryWatch.current = null;
    };
  }, [userId]);

  useEffect(() => {
    if (connection.current?.connected) retryWatch.current?.();
  }, [organizationId, incidentId]);

  const setTypingActive = useCallback(active => {
    connection.current?.volatile.emit('typing:set', { active });
  }, []);
  const dismissNotice = useCallback(() => setNotice(null), []);
  return {
    status, listRevision, detailRevision, discussionRevision, notificationRevision, setTypingActive, dismissNotice,
    onlineUserIds: presence && presence.organizationId === organizationId ? presence.onlineUserIds : [],
    notice: notice?.organizationId === organizationId ? notice : null,
    typingUserIds: [...new Set(Object.values(typing).filter(event =>
      event.organizationId === organizationId && event.incidentId === incidentId).map(event => event.userId))],
  };
}
