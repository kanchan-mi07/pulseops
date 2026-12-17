import { useCallback, useEffect } from 'react';
import { api } from '../api/client.js';
import { useResource } from './useResource.js';

export function useNotificationCount(organizationId, revision) {
  const path = organizationId && `/organizations/${organizationId}/notifications/unread-count`;
  const request = useCallback(options => path ? api.get(path, options) :
    Promise.resolve({ data: { data: { unreadCount: 0 } } }), [path]);
  const { data, reload } = useResource(path, request);

  useEffect(reload, [reload, revision]);
  useEffect(() => {
    if (!path) return;
    const interval = window.setInterval(reload, 30000);
    window.addEventListener('focus', reload);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', reload);
    };
  }, [path, reload]);

  return { unreadCount: data?.unreadCount ?? 0, reload };
}
