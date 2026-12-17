import { Server } from 'socket.io';
import { z } from 'zod';
import { Membership } from '../models/accounts.js';
import { Incident } from '../models/incidents.js';
import { id } from '../validators/accounts.js';
import { validateAccessToken } from '../services/sessions.js';

const target = z.strictObject({ organizationId: id, incidentId: id.optional() });
const typingInput = z.strictObject({ active: z.boolean() });
const orgRoom = id => `org:${id}`;
const incidentRoom = (organizationId, incidentId) => `org:${organizationId}:incident:${incidentId}`;
const typingTimeout = 3000;
const matches = (socket, organizationId) => socket.data.organizationId === organizationId;

export function attachCollaboration(server, config, events) {
  const io = new Server(server, {
    cors: { origin: config.APP_ORIGIN },
    allowRequest: (req, done) => done(null, !req.headers.origin || req.headers.origin === config.APP_ORIGIN),
    maxHttpBufferSize: 8192,
  });

  io.use(async (socket, next) => {
    try {
      const session = await validateAccessToken(config, socket.handshake.auth.token);
      if (!session) throw new Error('Session invalid');
      socket.data.userId = session.user.id;
      socket.data.familyId = session.familyId;
      socket.data.expiry = session.expiresAt;
      socket.data.watchRevision = 0;
      socket.data.lastTypingAt = 0;
      next();
    } catch {
      const error = new Error('Sign in to connect to live updates.');
      error.data = { code: 'UNAUTHENTICATED' };
      next(error);
    }
  });

  function presence(organizationId) {
    const users = new Set();
    for (const socketId of io.of('/').adapter.rooms.get(orgRoom(organizationId)) ?? []) {
      const socket = io.of('/').sockets.get(socketId);
      if (socket) users.add(socket.data.userId);
    }
    io.to(orgRoom(organizationId)).emit('presence:changed', { organizationId, onlineUserIds: [...users] });
  }

  function clearTyping(socket) {
    if (!socket.data.typingTimer) return;
    clearTimeout(socket.data.typingTimer);
    socket.data.typingTimer = null;
    const { organizationId, incidentId, userId } = socket.data;
    socket.to(incidentRoom(organizationId, incidentId)).emit('typing:changed', {
      organizationId, incidentId, userId, connectionId: socket.id, active: false,
    });
  }

  function leave(socket) {
    const { organizationId, incidentId } = socket.data;
    if (!organizationId) return;
    clearTyping(socket);
    if (incidentId) socket.leave(incidentRoom(organizationId, incidentId));
    socket.leave(orgRoom(organizationId));
    socket.data.organizationId = undefined;
    socket.data.incidentId = undefined;
    socket.data.role = undefined;
    presence(organizationId);
  }

  io.on('connection', socket => {
    const expire = setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.expiry - Date.now()));
    let windowStart = Date.now();
    let watchRequests = 0;

    socket.on('workspace:watch', async (payload, reply) => {
      if (typeof reply !== 'function') return;
      const parsed = target.safeParse(payload);
      if (!parsed.success || Date.now() >= socket.data.expiry) return reply({ ok: false, code: 'INVALID_WATCH' });
      if (Date.now() - windowStart >= 60000) { windowStart = Date.now(); watchRequests = 0; }
      if (++watchRequests > 60) return reply({ ok: false, code: 'RATE_LIMITED' });

      const { organizationId: rawOrgId, incidentId: rawIncidentId } = parsed.data;
      const organizationId = rawOrgId.toLowerCase();
      const incidentId = rawIncidentId?.toLowerCase();
      const revision = ++socket.data.watchRevision;
      socket.data.pendingOrganizationId = organizationId;
      try {
        const membership = await Membership.findOne({ organizationId, userId: socket.data.userId }).select('role').lean();
        if (!membership) return reply({ ok: false, code: 'NOT_FOUND' });
        if (incidentId && !await Incident.exists({ organizationId, _id: incidentId, deletedAt: null })) {
          return reply({ ok: false, code: 'NOT_FOUND' });
        }
        if (!socket.connected || revision !== socket.data.watchRevision) return reply({ ok: false, code: 'SUPERSEDED' });
        if (socket.data.organizationId !== organizationId) {
          leave(socket);
          socket.join(orgRoom(organizationId));
          socket.data.organizationId = organizationId;
        }
        if (socket.data.incidentId !== incidentId) {
          clearTyping(socket);
          if (socket.data.incidentId) socket.leave(incidentRoom(organizationId, socket.data.incidentId));
          if (incidentId) socket.join(incidentRoom(organizationId, incidentId));
          socket.data.incidentId = incidentId;
        }
        socket.data.role = membership.role;
        reply({ ok: true });
        presence(organizationId);
      } catch {
        reply({ ok: false, code: 'UNAVAILABLE' });
      } finally {
        if (revision === socket.data.watchRevision) socket.data.pendingOrganizationId = undefined;
      }
    });

    socket.on('workspace:leave', () => {
      socket.data.watchRevision++;
      socket.data.pendingOrganizationId = undefined;
      leave(socket);
    });

    socket.on('typing:set', payload => {
      const parsed = typingInput.safeParse(payload);
      const { organizationId, incidentId, userId } = socket.data;
      if (!parsed.success || !incidentId || socket.data.role === 'Viewer' || Date.now() >= socket.data.expiry) return;
      if (!parsed.data.active) return clearTyping(socket);
      if (Date.now() - socket.data.lastTypingAt < 700) return;
      socket.data.lastTypingAt = Date.now();
      clearTimeout(socket.data.typingTimer);
      socket.data.typingTimer = setTimeout(() => clearTyping(socket), typingTimeout);
      socket.to(incidentRoom(organizationId, incidentId)).emit('typing:changed', {
        organizationId, incidentId, userId, connectionId: socket.id, active: true,
      });
    });

    socket.on('disconnecting', () => {
      clearTimeout(expire);
      leave(socket);
    });
  });

  function incidentEvent(data) {
    const { title, assigneeId, ...change } = data;
    io.to(orgRoom(data.organizationId)).emit('incident:changed', change);
    if (data.assigneeId) {
      for (const socket of io.of('/').sockets.values()) {
        if (matches(socket, data.organizationId) && socket.data.userId === data.assigneeId &&
            socket.data.userId !== data.actorId) {
          socket.emit('notification:assignment', {
            organizationId: data.organizationId, incidentId: data.incidentId, title: data.title,
          });
        }
      }
    }
    if (data.kind === 'deleted') {
      for (const socket of io.of('/').sockets.values()) {
        if (matches(socket, data.organizationId) && socket.data.incidentId === data.incidentId) {
          clearTyping(socket);
          socket.leave(incidentRoom(data.organizationId, data.incidentId));
          socket.data.incidentId = undefined;
        }
      }
    }
  }

  function commentEvent(data) {
    io.to(incidentRoom(data.organizationId, data.incidentId)).emit('comment:created', data);
  }

  function membershipRemoved({ organizationId, userId }) {
    for (const socket of io.of('/').sockets.values()) {
      if (socket.data.userId !== userId) continue;
      const pending = socket.data.pendingOrganizationId === organizationId;
      const watching = matches(socket, organizationId);
      if (pending) {
        socket.data.watchRevision++;
        socket.data.pendingOrganizationId = undefined;
      }
      if (watching) {
        leave(socket);
        socket.emit('workspace:revoked', { organizationId });
      }
    }
  }

  function sessionEnded({ familyId, userId }) {
    for (const socket of io.of('/').sockets.values()) {
      if (familyId ? socket.data.familyId === familyId : socket.data.userId === userId) socket.disconnect(true);
    }
  }

  function membershipRole({ organizationId, userId, role }) {
    for (const socket of io.of('/').sockets.values()) {
      if (socket.data.userId !== userId) continue;
      if (socket.data.pendingOrganizationId === organizationId) {
        socket.data.watchRevision++;
        socket.data.pendingOrganizationId = undefined;
      }
      if (matches(socket, organizationId)) {
        socket.data.role = role;
        if (role === 'Viewer') clearTyping(socket);
        socket.emit('workspace:role', { organizationId, role });
      }
    }
  }

  function notificationAvailable({ organizationId, recipientId }) {
    for (const socket of io.of('/').sockets.values()) {
      if (matches(socket, organizationId) && socket.data.userId === recipientId) {
        socket.emit('notification:available', { organizationId });
      }
    }
  }

  events.on('incident:changed', incidentEvent);
  events.on('comment:created', commentEvent);
  events.on('membership:removed', membershipRemoved);
  events.on('membership:role', membershipRole);
  events.on('session:ended', sessionEnded);
  events.on('notification:available', notificationAvailable);
  server.once('close', () => {
    events.off('incident:changed', incidentEvent);
    events.off('comment:created', commentEvent);
    events.off('membership:removed', membershipRemoved);
    events.off('membership:role', membershipRole);
    events.off('session:ended', sessionEnded);
    events.off('notification:available', notificationAvailable);
  });
  return io;
}
