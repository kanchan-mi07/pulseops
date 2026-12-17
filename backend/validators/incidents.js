import { z } from 'zod';
import { severities, statuses } from '../models/incidents.js';
import { id } from './accounts.js';

const tags = z.array(z.string().trim().min(1).max(32)).max(12)
  .transform(values => [...new Set(values.map(value => value.toLowerCase()))]);
const editable = {
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(1).max(12000),
  severity: z.enum(severities),
  priority: z.number().int().min(1).max(4),
  assigneeId: id.nullable(),
  tags,
  errorLogs: z.string().max(32000),
};
export const createIncident = z.strictObject({
  ...editable, assigneeId: editable.assigneeId.optional(), tags: tags.optional(), errorLogs: editable.errorLogs.optional(),
});
export const updateIncident = z.strictObject({
  ...editable, status: z.enum(statuses), expectedRevision: z.number().int().min(0),
}).partial().refine(value => Object.keys(value).some(key => key !== 'expectedRevision'), 'Provide at least one field to update.');
function integer(min, max, fallback) {
  return z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(min).max(max)).optional().transform(value => value ?? fallback);
}
export const paging = { page: integer(1, 10000, 1), limit: integer(1, 100, 20) };
export const listIncidents = z.strictObject({
  ...paging,
  search: z.string().trim().max(100).optional(),
  severity: z.enum(severities).optional(),
  status: z.enum(statuses).optional(),
  assigneeId: z.union([id, z.literal('unassigned')]).optional(),
  sort: z.enum(['newest', 'oldest', 'priority']).optional().transform(value => value ?? 'newest'),
});
export const comment = z.strictObject({ body: z.string().trim().min(1).max(4000) });
