import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, message } from '../api/client.js';
import { Form, Field } from '../components/Form.jsx';
import { useResource } from '../hooks/useResource.js';

function Deliveries({ path }) {
  const [page, setPage] = useState(1);
  const query = `${path}/deliveries?page=${page}`;
  const request = useCallback(options => api.get(query, options), [query]);
  const result = useResource(query, request);
  return <div className="webhook-deliveries">
    <div className="incident-actions"><h3>Accepted deliveries</h3><button type="button" className="secondary" onClick={result.reload}>Refresh</button></div>
    {result.error && <p className="error" role="alert">{result.error}</p>}
    {!result.error && !result.data && <p role="status">Loading deliveries…</p>}
    {result.data && (result.data.items.length ? <>
      <div className="incident-table-wrap"><table className="incident-table">
        <thead><tr><th>Delivery key</th><th>Received</th><th>Incident</th></tr></thead>
        <tbody>{result.data.items.map(item => <tr key={item.id}>
          <td>{item.key}</td><td><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time></td>
          <td><Link to={`/app/incidents/${item.incidentId}`}>Open incident</Link></td>
        </tr>)}</tbody>
      </table></div>
      {result.data.totalPages > 1 && <nav className="incident-pager" aria-label="Delivery pages">
        <button className="secondary" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
        <span>Page {page} of {result.data.totalPages}</span>
        <button className="secondary" disabled={page >= result.data.totalPages} onClick={() => setPage(value => value + 1)}>Next</button>
      </nav>}
    </> : <p className="muted">No deliveries yet.</p>)}
  </div>;
}

function CopyField({ label, value }) {
  const [feedback, setFeedback] = useState('');
  return <div className="webhook-copy">
    <label>{label}<input readOnly value={value} spellCheck={false} onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" className="secondary" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setFeedback('Copied.'); }
      catch { setFeedback('Select the field to copy it manually.'); }
    }}>Copy</button>
    {feedback && <small role="status">{feedback}</small>}
  </div>;
}

export function Webhooks({ org }) {
  const [revealed, setRevealed] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const path = `/organizations/${org.id}/webhooks`;
  const allowed = ['Owner', 'Admin'].includes(org.role);
  const request = useCallback(options => allowed ? api.get(path, options) : Promise.resolve({ data: { data: [] } }), [allowed, path]);
  const result = useResource(path, request);
  const url = id => `${window.location.origin}/api/v1/hooks/${org.id}/${id}`;

  async function update(webhook, rotate) {
    if (rotate && !window.confirm('Rotate this webhook secret? The previous secret will stop working immediately.')) return;
    setBusy(true);
    setError(null);
    try {
      if (rotate) {
        const { data } = await api.post(`${path}/${webhook.id}/rotate`);
        setRevealed(data.data);
      } else {
        await api.patch(`${path}/${webhook.id}`, { enabled: !webhook.enabled });
      }
      result.reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) return <><h1>Webhooks</h1><p>Webhook settings are available to organization Owners and Admins.</p></>;
  return <>
    <h1>Webhooks</h1>
    <section className="panel"><h2>Create a webhook</h2>
      <p className="muted">Accept incident reports from an external service. Each request needs a bearer secret and an Idempotency-Key header.</p>
      <Form reset label="Create webhook" action={async fields => {
        const { data } = await api.post(path, fields);
        setRevealed(data.data); result.reload();
      }}><Field label="Webhook name" name="name" minLength={2} maxLength={80} /></Form>
    </section>
    {revealed && <section className="panel" aria-label="New webhook credentials">
      <h2>Credentials for {revealed.name}</h2>
      <p>Save this secret now. You can rotate it later to get a new one.</p>
      <CopyField key={revealed.secret} label="Bearer secret" value={revealed.secret} />
      <CopyField key={revealed.id} label="Webhook URL" value={url(revealed.id)} />
      <button type="button" className="secondary" onClick={() => setRevealed(null)}>Hide secret</button>
    </section>}
    {error && <p className="error" role="alert">{error}</p>}
    {result.error && <p className="error" role="alert">{result.error} <button className="secondary" onClick={result.reload}>Retry</button></p>}
    {!result.error && !result.data && <p role="status">Loading webhooks…</p>}
    {result.data?.length === 0 && <p className="muted">No webhooks yet.</p>}
    {result.data?.map(webhook => <section className="panel" key={webhook.id}>
      <h2>{webhook.name}</h2>
      <p className={webhook.enabled ? 'online' : 'muted'}>{webhook.enabled ? 'Enabled' : 'Disabled'}</p>
      <CopyField label="Webhook URL" value={url(webhook.id)} />
      <div className="incident-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => update(webhook, false)}>{webhook.enabled ? 'Disable' : 'Enable'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => update(webhook, true)}>Rotate secret</button>
        <button type="button" className="secondary" aria-expanded={expanded === webhook.id}
          onClick={() => setExpanded(value => value === webhook.id ? null : webhook.id)}>
          {expanded === webhook.id ? 'Hide deliveries' : 'View deliveries'}
        </button>
      </div>
      {expanded === webhook.id && <Deliveries path={`${path}/${webhook.id}`} />}
    </section>)}
  </>;
}
