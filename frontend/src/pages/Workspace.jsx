import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Bell, ChartNoAxesCombined, CircleUserRound, LayoutDashboard, LogOut, Menu, Settings, Siren, Users, Webhook, X } from 'lucide-react';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, message } from '../api/client.js';
import { Field, Form } from '../components/Form.jsx';
import { Brand } from '../components/Brand.jsx';
import { GoogleAccess, googleFeedback } from '../components/GoogleAccess.jsx';
import { useSession } from '../context/Session.jsx';
import { useCollaboration } from '../hooks/useCollaboration.js';
import { useNotificationCount } from '../hooks/useNotificationCount.js';
import { IncidentDetail, IncidentList, NewIncident } from './Incidents.jsx';
import { Notifications } from './Notifications.jsx';
import { Webhooks } from './Webhooks.jsx';

const Analytics = lazy(() => import('./Analytics.jsx'));

const canManage = (actor, target) => target !== 'Owner' && (actor === 'Owner' || (actor === 'Admin' && target !== 'Admin'));
const admin = role => ['Admin', 'Owner'].includes(role);

function RoleField({ actor, value = 'Developer' }) {
  return <label>Role<select name="role" defaultValue={value}>
    {['Admin', 'Developer', 'Viewer'].filter(role => canManage(actor, role)).map(role => <option key={role}>{role}</option>)}
  </select></label>;
}

export function Team({ org, reloadOrganizations, collaboration }) {
  const [members, setMembers] = useState(null);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState('');
  const path = `/organizations/${org.id}`;
  const load = useCallback(async () => {
    const { data } = await api.get(`${path}/members`);
    setMembers(data.data);
    setError(null);
  }, [path]);
  useEffect(() => { load().catch(error => setError(message(error))); }, [load]);
  return <>
    <h1>Team</h1>
    {admin(org.role) && <section className="panel"><h2>Invite a teammate</h2>
      <Form label="Send invitation" reset success="Invitation sent." action={fields => api.post(`${path}/invitations`, fields)}>
        <Field label="Email" name="email" type="email" /><RoleField actor={org.role} />
      </Form>
    </section>}
    <section className="panel"><h2>Members</h2>
      {feedback && <p role="status" className="success action-feedback">{feedback}</p>}
      {error && <p role="alert" className="error">{error} <button onClick={() => load().catch(error => setError(message(error)))}>Retry</button></p>}
      {!members && !error && <p role="status">Loading members…</p>}
      {members?.map(row => <div key={row.id} className="member">
        <div><strong>{row.user.name}</strong><div className="muted">{row.user.email}</div>
          <span className="role-badge">{row.role}</span>
          {collaboration.status === 'live' && <span className={collaboration.onlineUserIds.includes(row.user.id) ? 'online' : 'muted'}>
            {collaboration.onlineUserIds.includes(row.user.id) ? 'Online' : 'Offline'}
          </span>}
        </div>
        {canManage(org.role, row.role) ? <>
          <Form key={row.role} label="Save role" action={async fields => {
            setFeedback('');
            await api.patch(`${path}/members/${row.id}`, fields);
            setMembers(previous => previous.map(item => item.id === row.id ? { ...item, role: fields.role } : item));
            setFeedback(row.role === fields.role ? `${row.user.name} is already a ${row.role}.` :
              `${row.user.name}’s role was updated to ${fields.role}.`);
          }}><RoleField actor={org.role} value={row.role} /></Form>
          <button className="secondary" onClick={async () => {
            if (!window.confirm(`Remove ${row.user.name} from ${org.name}?`)) return;
            try { await api.delete(`${path}/members/${row.id}`); await load(); }
            catch (error) { setError(message(error)); }
          }}>Remove</button>
          {org.role === 'Owner' && row.role === 'Admin' && <button className="secondary" onClick={async () => {
            if (!window.confirm(`Transfer ownership of ${org.name} to ${row.user.name}? Your role will become Admin.`)) return;
            try {
              await api.post(`${path}/ownership-transfer`, { membershipId: row.id });
              await Promise.all([load(), reloadOrganizations()]);
            } catch (error) {
              setError(message(error));
            }
          }}>Transfer ownership</button>}
        </> : null}
      </div>)}
    </section>
  </>;
}

export function Workspace() {
  const { user, setUser, signOut } = useSession();
  const { pathname, search, state } = useLocation();
  const { incidentId } = useParams();
  const navigate = useNavigate();
  const [organizations, setOrganizations] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(() => localStorage.getItem('pulseops.organization'));
  const [error, setError] = useState(null);
  const linkedOrganization = incidentId && new URLSearchParams(search).get('organization');
  const org = organizations?.find(item => item.id === linkedOrganization) ??
    organizations?.find(item => item.id === active) ?? organizations?.[0];

  const load = useCallback(async () => {
    const { data } = await api.get('/organizations');
    setOrganizations(data.data);
    setError(null);
  }, []);
  const collaboration = useCollaboration({
    userId: user.id, organizationId: org?.id, incidentId, reloadOrganizations: load,
  });
  const notifications = useNotificationCount(org?.id, collaboration.notificationRevision);
  useEffect(() => { load().catch(error => setError(message(error))); }, [load]);

  function select(id) {
    localStorage.setItem('pulseops.organization', id);
    setActive(id);
  }
  const profile = pathname.endsWith('/profile');
  const googleStatus = new URLSearchParams(search).get('google');
  const team = pathname.endsWith('/team');
  const settings = pathname.endsWith('/settings');
  const notificationPage = pathname === '/app/notifications';
  const analyticsPage = pathname === '/app/analytics';
  const webhooksPage = pathname === '/app/webhooks';
  const incidents = pathname.startsWith('/app/incidents');
  const newIncident = pathname === '/app/incidents/new';

  return <div className="workspace">
    <aside><div className="sidebar-header"><Brand to="/app" />
      <button type="button" className="secondary mobile-menu-toggle" aria-expanded={menuOpen} aria-controls="workspace-menu"
        onClick={() => setMenuOpen(value => !value)}>
        {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />} Menu
      </button></div>
      <div className="sidebar-controls" id="workspace-menu" data-open={menuOpen}>
      {org && <label>Organization<select value={org.id} onChange={event => {
        select(event.target.value);
        if (incidents) navigate('/app/incidents', { replace: true });
        setMenuOpen(false);
      }}>
        {organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <nav aria-label="Workspace navigation" onClick={event => {
        if (event.target.closest('a')) setMenuOpen(false);
      }}><NavLink end to="/app"><LayoutDashboard aria-hidden="true" />Workspace</NavLink>
        {org && <><NavLink to="/app/incidents"><Siren aria-hidden="true" />Incidents</NavLink>
          <NavLink to="/app/notifications"><Bell aria-hidden="true" />Notifications
            {notifications.unreadCount > 0 && <span className="notification-badge" aria-label={`${notifications.unreadCount} unread`}>
              {notifications.unreadCount > 99 ? '99+' : notifications.unreadCount}
            </span>}
          </NavLink>
          <NavLink to="/app/analytics"><ChartNoAxesCombined aria-hidden="true" />Analytics</NavLink>
          <NavLink to="/app/team"><Users aria-hidden="true" />Team</NavLink>
          {admin(org.role) && <NavLink to="/app/webhooks"><Webhook aria-hidden="true" />Webhooks</NavLink>}
          <NavLink to="/app/settings"><Settings aria-hidden="true" />Settings</NavLink></>}
        <NavLink to="/app/profile"><CircleUserRound aria-hidden="true" />Profile</NavLink>
      </nav>
      <div className="sidebar-account">
        <span className="sidebar-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
        <div><strong>{user.name}</strong><small>{org?.role ?? 'Account'}</small></div>
        <button type="button" className="secondary" aria-label="Sign out" title="Sign out"
          onClick={() => signOut().catch(error => setError(message(error)))}><LogOut size={17} aria-hidden="true" /></button>
      </div>
      </div>
    </aside>
    <main>
      {org && <div className="workspace-topbar">
        <span>{org.name}</span>
      </div>}
      {org && collaboration.status === 'offline' && <p className="workspace-sync-notice" role="status">
        Automatic updates are temporarily unavailable. Refresh to see the latest changes.
      </p>}
      {collaboration.notice && <div className="panel live-notice" role="status">
        <div>Assigned to you: <Link to={`/app/incidents/${collaboration.notice.incidentId}`}
          onClick={collaboration.dismissNotice}>{collaboration.notice.title}</Link></div>
        <button type="button" className="secondary" onClick={collaboration.dismissNotice}>Dismiss</button>
      </div>}
      {error && <p className="error" role="alert">{error} <button onClick={() => load().catch(error => setError(message(error)))}>Reload organizations</button></p>}
      {profile ? <section className="panel"><h1>Profile</h1><p>{user.email}</p>
        <Form label="Save profile" success="Profile saved." action={async fields => {
          const { data } = await api.patch('/me', fields); setUser(data.data);
        }}><Field label="Name" name="name" defaultValue={user.name} minLength={2} maxLength={80} /></Form>
        <div className="profile-provider"><h2>Google sign-in</h2>
          {googleStatus === 'linked' && <p className="success" role="status">Google account linked.</p>}
          {googleFeedback(googleStatus) && <p className="error" role="alert">{googleFeedback(googleStatus)}</p>}
          <GoogleAccess link connected={user.googleConnected} />
        </div>
      </section> : !organizations ? (error ? null : <p role="status">Loading workspace…</p>) :
        analyticsPage ? (org ? <Suspense fallback={<p role="status">Loading analytics…</p>}>
          <Analytics key={org.id} org={org} />
        </Suspense> : <p>Create an organization to view analytics.</p>) :
        webhooksPage ? (org ? <Webhooks key={org.id} org={org} /> : <p>Create an organization to configure webhooks.</p>) :
        notificationPage ? (org ? <Notifications key={org.id} org={org} revision={collaboration.notificationRevision} onRead={notifications.reload} /> :
          <p>Create an organization in <Link to="/app">Workspace</Link> to receive incident notifications.</p>) :
        incidents ? (!org ? <p>Create an organization in <Link to="/app">Workspace</Link> to report incidents.</p> :
          newIncident ? <NewIncident key={org.id} org={org} /> :
          incidentId ? <IncidentDetail key={`${org.id}/${incidentId}`} org={org} listQuery={state?.listQuery} collaboration={collaboration} /> :
          <IncidentList key={org.id} org={org} collaboration={collaboration} />) :
        team && org ? <Team key={org.id} org={org} reloadOrganizations={load} collaboration={collaboration} /> :
        settings && org ? <section className="panel"><h1>Organization settings</h1>
          <p>{org.slug}</p>{admin(org.role) ? <Form key={org.id} label="Save settings" success="Settings saved." action={async fields => {
            await api.patch(`/organizations/${org.id}`, fields); await load();
          }}><Field label="Organization name" name="name" defaultValue={org.name} minLength={2} maxLength={80} /></Form> : <p>{org.name}</p>}
        </section> : <>
          <h1>{org ? org.name : 'Create your first organization'}</h1>
          {org && <div className="workspace-shortcuts">
            <Link className="panel" to="/app/incidents"><Siren aria-hidden="true" /><strong>Incidents</strong><span>Review and manage incident reports</span></Link>
            <Link className="panel" to="/app/notifications"><Bell aria-hidden="true" /><strong>Notifications</strong><span>{notifications.unreadCount} unread</span></Link>
            <Link className="panel" to="/app/analytics"><ChartNoAxesCombined aria-hidden="true" /><strong>Analytics</strong><span>Explore your response metrics</span></Link>
          </div>}
          <section className="panel"><h2>New organization</h2>
            <Form label="Create organization" reset success="Organization created." action={async fields => {
              const { data } = await api.post('/organizations', fields); select(data.data.id); await load();
            }}><Field label="Organization name" name="name" minLength={2} maxLength={80} /></Form>
          </section>
        </>}
    </main>
  </div>;
}
