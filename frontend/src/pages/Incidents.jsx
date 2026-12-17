import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, message } from '../api/client.js';
import { Form } from '../components/Form.jsx';
import { IncidentAssistant } from '../components/IncidentAssistant.jsx';
import { SourceDiagnostics } from '../components/SourceDiagnostics.jsx';
import { IncidentFields, incidentInput, severities, statuses } from '../components/IncidentFields.jsx';
import { useResource } from '../hooks/useResource.js';

const listPath = '/app/incidents';
const canEdit = role => ['Owner', 'Admin', 'Developer'].includes(role);
const canDelete = role => ['Owner', 'Admin'].includes(role);
const formatDate = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function IncidentState({ result, label }) {
  if (result.error) return <p role="alert" className="error">{result.error} <button type="button" className="secondary" onClick={result.reload}>Retry</button></p>;
  if (!result.data) return <p role="status">Loading {label}…</p>;
  return null;
}

function Pager({ result, setPage, label }) {
  return result.totalPages > 1 && <nav className="incident-pager" aria-label={label}>
    <button type="button" className="secondary" disabled={result.page <= 1} onClick={() => setPage(result.page - 1)}>Previous</button>
    <span>Page {result.page} of {result.totalPages}</span>
    <button type="button" className="secondary" disabled={result.page >= result.totalPages} onClick={() => setPage(result.page + 1)}>Next</button>
  </nav>;
}

function Severity({ value }) {
  return <span className="severity" data-severity={value.toLowerCase()}>{value}</span>;
}

function memberName(people, id) {
  return id ? people.get(id) ?? 'Former member' : 'Unassigned';
}

function useMembers(org) {
  const path = `/organizations/${org.id}/members`;
  const request = useCallback(options => api.get(path, options), [path]);
  return useResource(path, request);
}

export function IncidentList({ org, collaboration }) {
  const [params, setParams] = useSearchParams();
  const query = params.toString();
  const filtered = ['search', 'status', 'severity', 'assigneeId'].some(field => params.has(field));
  const path = `/organizations/${org.id}/incidents`;
  const request = useCallback(options => api.get(query ? `${path}?${query}` : path, options), [path, query]);
  const result = useResource(`${path}?${query}`, request);
  useEffect(result.reload, [result.reload, collaboration.listRevision]);
  const members = useMembers(org);
  const people = new Map(members.data?.map(row => [row.user.id, row.user.name]));

  function filter(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setParams(Object.fromEntries(Object.entries(values).filter(([, value]) => value)));
  }

  function setPage(page) {
    setParams(previous => {
      const updated = new URLSearchParams(previous);
      updated.set('page', String(page));
      return updated;
    });
  }

  function clearFilters(event) {
    event.currentTarget.form?.reset();
    setParams({});
  }

  return <>
    <div className="incident-heading"><h1>Incidents</h1>
      {canEdit(org.role) && <Link className="button" to={`${listPath}/new`}>Create incident</Link>}
    </div>
    <form className="panel incident-filters" key={query} onSubmit={filter}>
      <label>Search<input name="search" type="search" placeholder="Title, description, or tag" maxLength={100} defaultValue={params.get('search') ?? ''} /></label>
      <div className="incident-filter-row"><div className="incident-filter-fields">
      <label>Status<select name="status" defaultValue={params.get('status') ?? ''}><option value="">All statuses</option>
        {statuses.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Severity<select name="severity" defaultValue={params.get('severity') ?? ''}><option value="">All severities</option>
        {severities.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Assignee<select name="assigneeId" defaultValue={params.get('assigneeId') ?? ''}>
        <option value="">Anyone</option><option value="unassigned">Unassigned</option>
        {members.data?.map(row => <option key={row.id} value={row.user.id}>{row.user.name}</option>)}
      </select></label>
      <label>Sort<select name="sort" defaultValue={params.get('sort') ?? 'newest'}>
        <option value="newest">Newest</option><option value="oldest">Oldest</option><option value="priority">Priority</option>
      </select></label>
      </div><div className="incident-filter-actions"><button type="submit">Apply</button>
        <button type="button" className="secondary" onClick={clearFilters}>Clear</button>
      </div></div>
    </form>
    {members.error && <IncidentState result={members} label="assignees" />}
    <IncidentState result={result} label="incidents" />
    {result.data && <section className="panel" aria-label="Incident results">
      <p className="muted">{result.data.total} {result.data.total === 1 ? 'incident' : 'incidents'}</p>
      {!result.data.items.length ? <div className="incident-empty">
        {filtered ? <><p>No incidents match these filters.</p><button type="button" className="secondary" onClick={clearFilters}>Clear filters</button></> :
          result.data.total > 0 ? <p>No incidents on this page.</p> : <>
            <p>{org.name} has no incidents yet.</p>
            {canEdit(org.role) && <Link className="button" to={`${listPath}/new`}>Create an incident</Link>}
          </>}
      </div> :
        <div className="incident-table-wrap"><table className="incident-table">
          <thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Priority</th><th>Assignee</th><th>Reported</th></tr></thead>
          <tbody>{result.data.items.map(incident => <tr key={incident.id}>
            <td><Link to={`${listPath}/${incident.id}`} state={{ listQuery: query }}>{incident.title}</Link>
              {incident.tags.length > 0 && <div className="muted">{incident.tags.join(', ')}</div>}
              {canEdit(org.role) && <Link className="incident-source-link" to={`${listPath}/${incident.id}#source-diagnostics`}
                state={{ listQuery: query }}>Source diagnostics</Link>}
            </td><td><Severity value={incident.severity} /></td><td>{incident.status}</td><td>P{incident.priority}</td>
            <td>{incident.assigneeId && !members.data ? '—' : memberName(people, incident.assigneeId)}</td>
            <td>{formatDate(incident.createdAt)}</td>
          </tr>)}</tbody>
        </table></div>}
      <Pager result={result.data} label="Incident pages" setPage={setPage} />
      {result.data.page > result.data.totalPages && result.data.page > 1 &&
        <button className="secondary" onClick={() => setPage(1)}>Return to first page</button>}
    </section>}
  </>;
}

export function NewIncident({ org }) {
  const navigate = useNavigate();
  const members = useMembers(org);
  return <>
    <Link to={listPath}>All incidents</Link><h1>Create incident</h1>
    {!canEdit(org.role) ? <p role="alert">Your role cannot create incidents.</p> : <>
      <IncidentState result={members} label="assignees" />
      {members.data && <section className="panel"><Form label="Create incident" action={async fields => {
        const { data } = await api.post(`/organizations/${org.id}/incidents`, incidentInput(fields));
        navigate(`${listPath}/${data.data.id}#source-diagnostics`, { replace: true, state: { created: true } });
      }}><IncidentFields members={members.data} /></Form></section>}
    </>}
  </>;
}

function activityChanges(changes, people) {
  return Object.entries(changes ?? {}).filter(([field]) => field !== 'commentId').map(([field, change]) => {
    if (change.edited) return field === 'errorLogs' ? 'Edited error logs' : 'Edited description';
    const display = value => field === 'assigneeId' ? memberName(people, value) :
      field === 'priority' ? `P${value}` : Array.isArray(value) ? value.join(', ') || 'None' : String(value ?? 'None');
    const label = field === 'assigneeId' ? 'Assignee' : field.charAt(0).toUpperCase() + field.slice(1);
    return label + (Object.hasOwn(change, 'from') ? `: ${display(change.from)} → ${display(change.to)}` : `: ${display(change.to)}`);
  });
}
const actions = { created: 'reported the incident', updated: 'updated the incident', commented: 'added a comment', attachment_added: 'uploaded an attachment' };

function IncidentFeed({ path, type, members, org, onComment, collaboration, revision }) {
  const [page, setPage] = useState(1);
  const request = useCallback(options => api.get(`${path}/${type}?page=${page}`, options), [path, type, page]);
  const result = useResource(`${path}/${type}/${page}`, request);
  useEffect(result.reload, [result.reload, revision]);
  const people = new Map(members?.map(row => [row.user.id, row.user.name]));
  const comments = type === 'comments';
  const typingTimer = useRef(null);
  const setTypingActive = collaboration.setTypingActive;
  const stopTyping = useCallback(() => {
    clearTimeout(typingTimer.current);
    setTypingActive(false);
  }, [setTypingActive]);
  useEffect(() => () => { if (comments) stopTyping(); }, [comments, stopTyping]);
  function announceTyping(event) {
    if (!event.currentTarget.value.trim()) { stopTyping(); return; }
    setTypingActive(true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(stopTyping, 1400);
  }
  const typingNames = collaboration.typingUserIds.map(id => memberName(people, id));
  return <section className="panel">
    <h2>{comments ? 'Discussion' : 'Activity history'}</h2>
    {comments && canEdit(org.role) && <Form label="Post comment" reset action={async fields => {
      stopTyping();
      await api.post(`${path}/comments`, fields);
      setPage(1); result.reload(); onComment();
    }}><label>Comment<textarea name="body" rows={3} maxLength={4000} onChange={announceTyping} onBlur={stopTyping} required /></label></Form>}
    {comments && typingNames.length > 0 && <p className="muted" role="status">
      {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…
    </p>}
    <IncidentState result={result} label={comments ? 'comments' : 'activity'} />
    {result.data && <>
      {!result.data.items.length && <p className="muted">{comments ? 'No comments yet.' : 'No activity yet.'}</p>}
      <ol className="incident-feed">{result.data.items.map(entry => <li key={entry.id}>
        <div><strong>{entry.webhookId ? 'Webhook' : memberName(people, comments ? entry.authorId : entry.actorId)}</strong>
          {!comments && ` ${actions[entry.action] ?? entry.action}`}
          <time dateTime={entry.createdAt}>{formatDate(entry.createdAt)}</time>
        </div>
        {comments ? <p className="incident-copy">{entry.body}</p> :
          activityChanges(entry.changes, people).map(change => <p className="muted" key={change}>{change}</p>)}
      </li>)}</ol>
      <Pager result={result.data} setPage={setPage} label={comments ? 'Comment pages' : 'Activity pages'} />
    </>}
  </section>;
}

export function IncidentDetail({ org, listQuery, collaboration }) {
  const { incidentId } = useParams();
  const { hash, state } = useLocation();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const path = `/organizations/${org.id}/incidents/${incidentId}`;
  const request = useCallback(options => api.get(path, options), [path]);
  const result = useResource(path, request);
  useEffect(result.reload, [result.reload, collaboration.detailRevision]);
  const members = useMembers(org);
  const incident = result.data;
  const loadedIncidentId = incident?.id;
  useEffect(() => {
    if (loadedIncidentId && hash === '#source-diagnostics') {
      document.getElementById('source-diagnostics')?.scrollIntoView?.({ block: 'start' });
    }
  }, [hash, loadedIncidentId]);
  const people = new Map(members.data?.map(row => [row.user.id, row.user.name]));
  const back = listQuery ? `${listPath}?${listQuery}` : listPath;

  function refreshActivity() { setHistoryVersion(version => version + 1); }

  async function remove() {
    if (!window.confirm(`Delete “${incident.title}”?`)) return;
    setDeleting(true);
    setActionError(null);
    try { await api.delete(path); navigate(back, { replace: true }); }
    catch (error) { setActionError(message(error)); setDeleting(false); }
  }

  async function download(file) {
    setActionError(null);
    try {
      const { data } = await api.get(`${path}/attachments/${file.id}`);
      window.location.assign(data.data.url);
    } catch (error) { setActionError(message(error)); }
  }

  return <>
    <Link to={back}>All incidents</Link>
    <IncidentState result={result} label="incident" />
    {actionError && <p role="alert" className="error">{actionError}</p>}
    {incident && <>
      <div className="incident-heading"><h1>{incident.title}</h1><div className="incident-actions">
        {canEdit(org.role) && <a className="button secondary" href="#source-diagnostics">Source diagnostics</a>}
        {canEdit(org.role) && <button className="secondary" onClick={() => setEditing(value => value ? null : incident)}>{editing ? 'Cancel edit' : 'Edit incident'}</button>}
        {canDelete(org.role) && <button className="danger" disabled={deleting} onClick={remove}>{deleting ? 'Deleting…' : 'Delete incident'}</button>}
      </div></div>
      {editing && canEdit(org.role) && <section className="panel"><h2>Edit incident</h2>
        {editing.revision !== incident.revision && <p role="status" className="muted">This incident changed while you were editing. Reopen the form to edit the latest version.</p>}
        <IncidentState result={members} label="assignees" />
        {members.data && <Form label="Save changes" action={async fields => {
          await api.patch(path, { ...incidentInput(fields, editing), expectedRevision: editing.revision });
          setEditing(null); result.reload(); refreshActivity();
        }}><IncidentFields incident={editing} members={members.data} /></Form>}
      </section>}
      <section className="panel">
        <h2>Overview</h2>
        <dl className="incident-metadata">
          <div><dt>Severity</dt><dd><Severity value={incident.severity} /></dd></div>
          <div><dt>Status</dt><dd>{incident.status}</dd></div>
          <div><dt>Priority</dt><dd>P{incident.priority}</dd></div>
          <div><dt>Assignee</dt><dd>{memberName(people, incident.assigneeId)}</dd></div>
          <div><dt>Reported by</dt><dd>{incident.sourceWebhookId ? 'Webhook' : memberName(people, incident.createdBy)}</dd></div>
          <div><dt>Reported</dt><dd>{formatDate(incident.createdAt)}</dd></div>
          <div><dt>Last updated</dt><dd>{formatDate(incident.updatedAt)}</dd></div>
          {incident.resolvedAt && <div><dt>Resolved</dt><dd>{formatDate(incident.resolvedAt)}</dd></div>}
        </dl>
        {incident.tags.length > 0 && <p className="muted">Tags: {incident.tags.join(', ')}</p>}
        <p className="incident-copy">{incident.description}</p>
      </section>
      {incident.errorLogs && <section className="panel"><h2>Error logs</h2><pre className="incident-log">{incident.errorLogs}</pre></section>}
      {canEdit(org.role) && <div id="source-diagnostics">
        {state?.created && <p className="success action-feedback" role="status">Incident created in {org.name}. Choose a source file to start checking it.</p>}
        <SourceDiagnostics path={path} locations={incident.stackLocations ?? []}
        assistantAvailable={incident.assistantAvailable}
        onResolve={incident.status === 'Resolved' ? undefined : async () => {
          await api.patch(path, { status: 'Resolved', expectedRevision: incident.revision });
          result.reload();
          refreshActivity();
        }} /></div>}
      {canEdit(org.role) && incident.assistantAvailable && <IncidentAssistant path={path} available />}
      {incident.uploadsAvailable && (canEdit(org.role) || incident.attachments.length > 0) && <section className="panel"><h2>Attachments</h2>
        {incident.attachments.length ? <ul>{incident.attachments.map(file =>
          <li key={file.id} className="incident-attachment"><button className="secondary" onClick={() => download(file)}>Download {file.name}</button>
            <span className="muted">{Math.max(1, Math.ceil(file.size / 1024))} KB</span></li>)}</ul>
          : <p className="muted">No attachments yet.</p>}
        {canEdit(org.role) && <Form label="Upload attachment" reset success="Attachment uploaded." action={async fields => {
          const form = new FormData();
          form.append('attachment', fields.attachment);
          await api.post(`${path}/attachments`, form); result.reload(); refreshActivity();
        }}><label>Attachment <small>PDF, PNG, JPEG, TXT, or LOG, up to 5 MB</small>
          <input type="file" name="attachment" accept=".pdf,.png,.jpg,.jpeg,.txt,.log" required /></label></Form>}
      </section>}
      <IncidentFeed key={`${path}/comments`} path={path} type="comments" members={members.data} org={org} onComment={refreshActivity}
        collaboration={collaboration} revision={collaboration.discussionRevision} />
      <IncidentFeed key={`${path}/activity/${historyVersion}`} path={path} type="activity" members={members.data} org={org}
        collaboration={collaboration} revision={collaboration.detailRevision + collaboration.discussionRevision} />
    </>}
  </>;
}
