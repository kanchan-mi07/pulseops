import { Field } from './Form.jsx';

export const severities = ['Critical', 'High', 'Medium', 'Low'];
export const statuses = ['Open', 'Investigating', 'Resolved'];

export function IncidentFields({ incident, members }) {
  const assignees = members.filter(row => row.role !== 'Viewer');
  const assigneeIsEligible = assignees.some(row => row.user.id === incident?.assigneeId);
  return <>
    <Field label="Title" name="title" minLength={3} maxLength={160} defaultValue={incident?.title} />
    <label>Description<textarea name="description" rows={5} maxLength={12000} required defaultValue={incident?.description} /></label>
    <div className="incident-fields">
      <label>Severity<select name="severity" defaultValue={incident?.severity ?? 'Medium'}>
        {severities.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Priority<select name="priority" defaultValue={incident?.priority ?? 3}>
        {[1, 2, 3, 4].map(value => <option key={value} value={value}>P{value}</option>)}
      </select></label>
      {incident && <label>Status<select name="status" defaultValue={incident.status}>
        {statuses.map(value => <option key={value}>{value}</option>)}
      </select></label>}
      <label>Assignee<select name="assigneeId" defaultValue={incident?.assigneeId ?? ''}>
        <option value="">Unassigned</option>
        {incident?.assigneeId && !assigneeIsEligible && <option value={incident.assigneeId}>Previous assignee</option>}
        {assignees.map(row => <option value={row.user.id} key={row.id}>{row.user.name} ({row.role})</option>)}
      </select></label>
    </div>
    <label>Tags <small>Separate tags with commas. Up to 12 tags.</small>
      <input name="tags" defaultValue={incident?.tags.join(', ')} maxLength={408} />
    </label>
    <label>Error logs<textarea className="log-input" name="errorLogs" rows={5} maxLength={32000} defaultValue={incident?.errorLogs} /></label>
  </>;
}

export function incidentInput(fields, incident) {
  const { assigneeId, tags, priority, ...rest } = fields;
  return {
    ...rest,
    priority: Number(priority),
    tags: tags.split(',').map(tag => tag.trim()).filter(Boolean),
    ...((assigneeId || null) !== incident?.assigneeId && { assigneeId: assigneeId || null }),
  };
}
