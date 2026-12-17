import { Incident, severities, statuses } from '../models/incidents.js';
import { Membership } from '../models/accounts.js';

const day = 86400000;
const bucket = (unit, extra = {}) => [
  { $group: { _id: { $dateTrunc: { date: '$createdAt', unit, timezone: 'UTC', ...extra } }, count: { $sum: 1 } } },
  { $sort: { _id: 1 } },
];
const group = field => [{ $group: { _id: '$' + field, count: { $sum: 1 } } }];

function trend(rows, start, end, unit) {
  const counts = new Map(rows.map(row => [row._id.toISOString(), row.count]));
  const cursor = new Date(start);
  if (unit === 'week') cursor.setUTCDate(cursor.getUTCDate() - (cursor.getUTCDay() + 6) % 7);
  else cursor.setUTCDate(1);
  const series = [];
  for (; cursor < end;) {
    series.push({ date: cursor.toISOString().slice(0, 10), count: counts.get(cursor.toISOString()) ?? 0 });
    if (unit === 'week') cursor.setUTCDate(cursor.getUTCDate() + 7);
    else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return series;
}
const countWhen = condition => ({ $sum: { $cond: [condition, 1, 0] } });
const elapsed = field => ({ $subtract: ['$' + field, '$createdAt'] });

export async function organizationAnalytics(organizationId, days, now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const start = new Date(end.getTime() - days * day);
  const acknowledged = { $and: [{ $eq: [{ $type: '$acknowledgedAt' }, 'date'] }, { $gte: ['$acknowledgedAt', '$createdAt'] }] };
  const resolved = { $and: [{ $eq: ['$status', 'Resolved'] }, { $eq: [{ $type: '$resolvedAt' }, 'date'] }, { $gte: ['$resolvedAt', '$createdAt'] }] };
  const [report] = await Incident.aggregate([
    { $match: { organizationId, deletedAt: null, createdAt: { $gte: start, $lt: end } } },
    { $facet: {
      totals: [{ $group: {
        _id: null, total: { $sum: 1 }, open: countWhen({ $eq: ['$status', 'Open'] }),
        resolved: countWhen({ $eq: ['$status', 'Resolved'] }), critical: countWhen({ $eq: ['$severity', 'Critical'] }),
        mttaMs: { $avg: { $cond: [acknowledged, elapsed('acknowledgedAt'), null] } },
        mttrMs: { $avg: { $cond: [resolved, elapsed('resolvedAt'), null] } },
        mttaSamples: countWhen(acknowledged), mttrSamples: countWhen(resolved),
      } }],
      severity: group('severity'), status: group('status'),
      assignees: [...group('assigneeId'), { $sort: { count: -1, _id: 1 } }],
      weekly: bucket('week', { startOfWeek: 'Monday' }), monthly: bucket('month'),
    } },
  ]);
  const { _id, ...totals } = report.totals[0] ?? {
    total: 0, open: 0, resolved: 0, critical: 0, mttaMs: null, mttrMs: null, mttaSamples: 0, mttrSamples: 0,
  };
  const names = new Map((await Membership.find({
    organizationId, userId: { $in: report.assignees.map(row => row._id).filter(Boolean) },
  }).populate('userId', 'name')).filter(row => row.userId).map(row => [row.userId.id, row.userId.name]));
  const categories = (labels, rows) => labels.map(label => ({ label, count: rows.find(row => row._id === label)?.count ?? 0 }));
  const former = report.assignees.filter(row => row._id && !names.has(String(row._id))).reduce((total, row) => total + row.count, 0);
  return {
    window: { from: start.toISOString(), toExclusive: end.toISOString(), days, timezone: 'UTC' }, totals,
    severity: categories(severities, report.severity), status: categories(statuses, report.status),
    assignees: [
      ...report.assignees.filter(row => !row._id || names.has(String(row._id))).map(row => ({
        id: row._id ? String(row._id) : 'unassigned', label: row._id ? names.get(String(row._id)) : 'Unassigned', count: row.count,
      })),
      ...(former ? [{ id: 'former', label: 'Former members', count: former }] : []),
    ],
    weekly: trend(report.weekly, start, end, 'week'), monthly: trend(report.monthly, start, end, 'month'),
  };
}
