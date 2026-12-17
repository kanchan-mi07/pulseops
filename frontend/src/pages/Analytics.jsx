import { useCallback, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';

const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
const tick = { fill: '#c6d0e0', fontSize: 12 };
const tooltip = { background: '#1a202c', border: '1px solid #424b5e', borderRadius: 8, color: '#f1f4fb' };
function duration(ms) {
  if (ms == null) return '—';
  const mins = ms / 60000;
  if (mins < 1) return number.format(Math.round(ms / 1000)) + ' s';
  return number.format(Math.round(mins * 10) / 10) + ' min';
}

function CountChart({ title, rows, color }) {
  return <section className="panel" aria-label={title}><h2>{title}</h2>
    <div className="analytics-chart"><ResponsiveContainer width="100%" height="100%">
      <BarChart data={rows} margin={{ left: 0, right: 8 }}>
        <CartesianGrid vertical={false} stroke="#323a49" />
        <XAxis dataKey="label" tick={tick} interval={0} />
        <YAxis allowDecimals={false} tick={tick} width={36} />
        <Tooltip contentStyle={tooltip} cursor={{ fill: '#293745' }} />
        <Bar dataKey="count" name="Incidents" fill={color} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer></div>
  </section>;
}

function Trends({ data, period, setPeriod }) {
  const formatter = period === 'weekly' ? date : month;
  const format = value => formatter.format(new Date(value + 'T00:00:00Z'));
  return <section className="panel" aria-label="Incident trends">
    <div className="incident-heading"><h2>Incident trends</h2>
      <label>Group by<select value={period} onChange={event => setPeriod(event.target.value)}>
        <option value="weekly">Week</option><option value="monthly">Month</option>
      </select></label>
    </div>
    <div className="analytics-chart"><ResponsiveContainer width="100%" height="100%">
      <LineChart data={data[period]} margin={{ left: 0, right: 15 }}>
        <CartesianGrid stroke="#323a49" />
        <XAxis dataKey="date" tickFormatter={format} tick={tick} minTickGap={20} />
        <YAxis allowDecimals={false} tick={tick} width={36} />
        <Tooltip contentStyle={tooltip} labelFormatter={format} />
        <Line dataKey="count" name="Incidents" stroke="#b7f6d2" strokeWidth={2} dot />
      </LineChart>
    </ResponsiveContainer></div>
  </section>;
}

export default function Analytics({ org }) {
  const [days, setDays] = useState('30');
  const [period, setPeriod] = useState('weekly');
  const path = `/organizations/${org.id}/analytics?days=${days}`;
  const request = useCallback(options => api.get(path, options), [path]);
  const result = useResource(path, request);
  const data = result.data;
  const totals = data?.totals;
  return <>
    <div className="incident-heading"><h1>Analytics</h1>
      <label>Reporting window<select value={days} onChange={event => setDays(event.target.value)}>
        {[7, 30, 90, 365].map(value => <option key={value} value={value}>Last {value} days</option>)}
      </select></label>
    </div>
    {result.error && <p className="error" role="alert">{result.error} <button className="secondary" onClick={result.reload}>Retry</button></p>}
    {!data && !result.error && <p role="status">Loading analytics…</p>}
    {data && <>
      <p className="muted">Incidents created in this window. Dates and trend buckets use UTC.</p>
      <dl className="analytics-metrics">
        {[
          ['Total incidents', number.format(totals.total)],
          ['Open', number.format(totals.open)],
          ['Resolved', number.format(totals.resolved)],
          ['Critical', number.format(totals.critical)],
          ['Mean time to acknowledge', duration(totals.mttaMs), totals.mttaSamples],
          ['Mean time to resolve', duration(totals.mttrMs), totals.mttrSamples],
        ].map(([label, value, samples]) => <div className="panel" key={label}>
          <dt>{label}</dt><dd>{value}</dd>
          {samples !== undefined && <small className="muted">{samples} {samples === 1 ? 'incident' : 'incidents'}</small>}
        </div>)}
      </dl>
      <Trends data={data} period={period} setPeriod={setPeriod} />
      <div className="analytics-grid">
        <CountChart title="Incidents by severity" rows={data.severity} color="#b7f6d2" />
        <CountChart title="Incidents by status" rows={data.status} color="#b4cbff" />
      </div>
      <section className="panel"><h2>Incidents by current assignee</h2>
        {data.assignees.length ? <div className="incident-table-wrap"><table className="incident-table">
          <thead><tr><th>Assignee</th><th>Incidents</th></tr></thead>
          <tbody>{data.assignees.map(row => <tr key={row.id}><td>{row.label}</td><td>{row.count}</td></tr>)}</tbody>
        </table></div> : <p className="muted">No incidents in this reporting window.</p>}
      </section>
    </>}
  </>;
}
