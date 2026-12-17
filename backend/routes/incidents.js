import { Router } from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { authenticate, requireMembership, requireRole } from '../middleware/access.js';
import { ActivityLog, Comment } from '../models/incidents.js';
import { MAX_UPLOAD, validateUpload } from '../services/attachments.js';
import { assistantContext, assistantTasks } from '../services/assistant.js';
import { inspectSource, proposeSourceFix, sourceInput, stackLocations } from '../services/source-diagnostics.js';
import * as service from '../services/incidents.js';
import { body, fail, HttpError, send } from '../utils/http.js';
import { id } from '../validators/accounts.js';
import * as schema from '../validators/incidents.js';

const edit = requireRole('Owner', 'Admin', 'Developer');
const upload = multer({ storage: multer.memoryStorage(), limits: {
  fileSize: MAX_UPLOAD, files: 1, fields: 0, parts: 2,
} }).single('attachment');

export function incidentRoutes(config, storage, events, assistant) {
  const router = Router({ mergeParams: true });
  router.use(authenticate(config), requireMembership);
  router.param('incidentId', (req, res, next, value) => { req.incidentId = id.parse(value); next(); });
  const organization = req => req.membership.organizationId;
  const assistantLimit = rateLimit({
    windowMs: 3600000, limit: 12, keyGenerator: req => req.user.id,
    standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'AI_LIMIT', 'You have reached the hourly suggestion limit.')),
  });
  function changed(req, incident, kind, assigneeId) {
    events.emit('incident:changed', {
      organizationId: String(organization(req)), actorId: req.user.id, incidentId: incident.id,
      kind, assigneeId: assigneeId && String(assigneeId), title: assigneeId ? incident.title : undefined,
    });
  }
  router.get('/', async (req, res) => send(res, await service.listIncidents(organization(req), schema.listIncidents.parse(req.query))));
  router.post('/', edit, body(schema.createIncident), async (req, res) => {
    const incident = await service.createIncident(organization(req), req.user.id, req.input, config.ESCALATION_MINUTES);
    changed(req, incident, 'created', incident.assigneeId);
    send(res, incident, 201);
  });
  router.get('/:incidentId', async (req, res) => {
    const incident = await service.findIncident(organization(req), req.incidentId);
    send(res, { ...service.incidentDetail(incident), uploadsAvailable: Boolean(storage), assistantAvailable: Boolean(assistant),
      stackLocations: stackLocations(incident.errorLogs) });
  });
  router.post('/:incidentId/source/check', edit, body(sourceInput), async (req, res) => {
    const incident = await service.findIncident(organization(req), req.incidentId);
    send(res, inspectSource(req.input, incident.errorLogs));
  });
  router.post('/:incidentId/source/fix', edit, body(sourceInput), assistantLimit, async (req, res) => {
    const incident = await service.findIncident(organization(req), req.incidentId);
    if (!assistant) fail(503, 'AI_UNAVAILABLE', 'Configure Gemini to generate suggested fixes.');
    send(res, await proposeSourceFix(assistant, req.input, incident));
  });
  router.post('/:incidentId/assistant', edit, body(z.strictObject({
    action: z.enum(Object.keys(assistantTasks)),
  })), assistantLimit, async (req, res) => {
    const organizationId = organization(req);
    const incident = await service.findIncident(organizationId, req.incidentId);
    if (!assistant) fail(503, 'AI_UNAVAILABLE', 'The AI assistant requires a Gemini API key and model.');
    const { action } = req.input;
    const comments = action === 'analyze_logs' ? [] : await Comment.find({ organizationId, incidentId: incident.id })
      .select('body createdAt').sort({ createdAt: -1, _id: -1 }).limit(15).lean();
    const context = assistantContext(incident, comments.reverse());
    if (action === 'summarize_discussion') delete context.errorLogs;
    res.set('Cache-Control', 'no-store');
    send(res, await assistant(action, context));
  });
  router.patch('/:incidentId', edit, body(schema.updateIncident), async (req, res) => {
    const { incident, assignmentChanged, modified } = await service.updateIncident(organization(req), req.incidentId, req.user.id, req.input, config.ESCALATION_MINUTES);
    if (modified) changed(req, incident, 'updated', assignmentChanged ? incident.assigneeId : undefined);
    send(res, incident);
  });
  router.delete('/:incidentId', requireRole('Owner', 'Admin'), async (req, res) => {
    await service.deleteIncident(organization(req), req.incidentId, req.user.id);
    changed(req, { id: req.incidentId }, 'deleted');
    res.sendStatus(204);
  });
  for (const [path, model, projection] of [
    ['comments', Comment, 'authorId body createdAt'],
    ['activity', ActivityLog, 'actorId webhookId action changes createdAt'],
  ]) {
    router.get(`/:incidentId/${path}`, async (req, res) => {
      const organizationId = organization(req);
      const incidentId = req.incidentId;
      const options = z.strictObject(schema.paging).parse(req.query);
      await service.findIncident(organizationId, incidentId);
      send(res, await service.pageOf(model, { organizationId, incidentId }, options, projection));
    });
  }
  router.post('/:incidentId/comments', edit, body(schema.comment), async (req, res) => {
    const comment = await service.addComment(organization(req), req.incidentId, req.user.id, req.input.body);
    events.emit('comment:created', {
      organizationId: String(organization(req)), incidentId: req.incidentId, actorId: req.user.id,
    });
    send(res, comment, 201);
  });
  router.post('/:incidentId/attachments', edit, async (req, res, next) => {
    const incident = await service.findIncident(organization(req), req.incidentId);
    if (!storage) fail(503, 'STORAGE_UNAVAILABLE', 'Attachment storage is unavailable. Configure Cloudinary.');
    if (incident.attachments.length >= 20) fail(409, 'ATTACHMENT_LIMIT', 'This incident already has 20 attachments.');
    next();
  }, upload, async (req, res) => {
    const { buffer, extension, ...metadata } = validateUpload(req.file);
    const organizationId = organization(req);
    const incidentId = req.incidentId;
    let storageId;
    try {
      storageId = await storage.upload({ organizationId, incidentId, extension, buffer });
    } catch {
      req.log.error('Attachment upload failed');
      fail(502, 'UPLOAD_FAILED', 'The storage provider could not upload the attachment. Try again.');
    }
    let attachment;
    try {
      attachment = await service.addAttachment(organizationId, incidentId, req.user.id, { ...metadata, storageId });
    } catch (error) {
      try {
        const stored = await service.hasStoredAttachment(organizationId, incidentId, storageId);
        if (!stored) await storage.remove(storageId);
      } catch {
        req.log.error('Attachment cleanup failed');
      }
      throw error;
    }
    changed(req, { id: incidentId }, 'attachment_added');
    send(res, attachment, 201);
  });
  router.get('/:incidentId/attachments/:attachmentId', async (req, res) => {
    const incident = await service.findIncident(organization(req), req.incidentId);
    const attachment = incident.attachments.id(id.parse(req.params.attachmentId));
    if (!attachment) fail(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found.');
    if (!storage) fail(503, 'STORAGE_UNAVAILABLE', 'Attachment storage is unavailable.');
    res.set('Cache-Control', 'no-store');
    send(res, { url: storage.downloadUrl(attachment.storageId) });
  });
  return router;
}
