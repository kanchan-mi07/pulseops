import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, message } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';

const labels = {
  incident_created: 'New incident',
  incident_critical: 'Critical incident',
  incident_assigned: 'Assigned to you',
  incident_resolved: 'Incident resolved',
  incident_escalated: 'Unresolved incident escalated',
};
const datetime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function Notifications({ org, revision, onRead }) {
  const [page, setPage] = useState(1);
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);
  const path = `/organizations/${org.id}/notifications`;
  const query = `?page=${page}&unread=${unread}`;
  const request = useCallback(options => api.get(path + query, options), [path, query]);
  const result = useResource(path + query, request);
  useEffect(result.reload, [result.reload, revision]);
  useEffect(() => {
    const timer = window.setInterval(result.reload, 30000);
    return () => window.clearInterval(timer);
  }, [result.reload]);

  async function mark(id) {
    setBusy(id ?? 'all');
    setError(null);
    setStatus(null);
    try {
      const { data } = await api.patch(id ? `${path}/${id}/read` : `${path}/read-all`);
      if (unread) setPage(1);
      result.reload();
      onRead();
      setStatus(id ? 'Notification marked as read.' : data.data.updated === 0
        ? 'No unread notifications to mark.' : 'All notifications marked as read.');
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(null);
    }
  }

  return <>
    <div className="incident-heading"><h1>Notifications</h1>
      <button type="button" className="secondary" disabled={Boolean(busy) || !result.data}
        onClick={() => mark()}>{busy === 'all' ? 'Marking…' : 'Mark all as read'}</button>
    </div>
    <section className="panel" aria-label="Notification inbox">
      <div className="notification-toolbar">
        <label className="notification-filter"><input type="checkbox" checked={unread} onChange={event => {
          setUnread(event.target.checked); setPage(1);
        }} />Unread only</label>
        {result.data && <span className="muted">{result.data.unreadCount} unread</span>}
      </div>
      {status && <p role="status">{status}</p>}
      {(error || result.error) && <p className="error" role="alert">{error || result.error}
        {result.error && <button type="button" className="secondary" onClick={result.reload}>Retry</button>}</p>}
      {!result.data && !result.error && <p role="status">Loading notifications…</p>}
      {result.data && <>
        {result.data.items.length === 0 && <p className="muted">{unread ? 'No unread notifications.' : 'No notifications yet.'}</p>}
        <ul className="notification-list">{result.data.items.map(item => <li key={item.id}>
          <div>
            <p className="notification-type">
              {!item.readAt && <span className="notification-dot" aria-label="Unread" role="img" />}
              {labels[item.type] ?? 'Incident update'}
            </p>
            <Link to={`/app/incidents/${item.incidentId}`}>{item.title}</Link>
            <time dateTime={item.createdAt}>{datetime.format(new Date(item.createdAt))}</time>
          </div>
          {!item.readAt && <button type="button" className="secondary" disabled={Boolean(busy)}
            onClick={() => mark(item.id)}>{busy === item.id ? 'Marking…' : 'Mark as read'}</button>}
        </li>)}</ul>
        {(result.data.totalPages > 1 || page > 1) && <nav className="incident-pager" aria-label="Notification pages">
          <button type="button" className="secondary" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</button>
          <span>Page {page} of {Math.max(1, result.data.totalPages)}</span>
          <button type="button" className="secondary" disabled={page >= result.data.totalPages} onClick={() => setPage(value => value + 1)}>Next</button>
        </nav>}
      </>}
    </section>
  </>;
}
