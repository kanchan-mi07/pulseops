import { useLayoutEffect } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SessionProvider, useSession } from './context/Session.jsx';
import { Account, Invite } from './pages/Account.jsx';
import { Workspace } from './pages/Workspace.jsx';
import { Landing } from './pages/Landing.jsx';

function Protected({ children }) {
  const { user, loading } = useSession();
  const location = useLocation();
  if (loading) return <main className="account" role="status">Checking your session…</main>;
  return user ? children : <Navigate to="/login" replace state={{ returnTo: location.pathname + location.search + location.hash }} />;
}

function ResetPageScroll() {
  const { pathname, hash } = useLocation();
  useLayoutEffect(() => { if (!hash) window.scrollTo(0, 0); }, [pathname, hash]);
  return null;
}

export default function App() {
  return <BrowserRouter><ResetPageScroll /><SessionProvider><Routes>
    <Route path="/" element={<Landing />} />
    {['login', 'register', 'forgot-password', 'reset-password'].map(mode =>
      <Route key={mode} path={`/${mode}`} element={<Account key={mode} mode={mode} />} />)}
    <Route path="/invite" element={<Protected><Invite /></Protected>} />
    {['/app', '/app/team', '/app/settings', '/app/profile', '/app/analytics', '/app/webhooks', '/app/notifications', '/app/incidents', '/app/incidents/new', '/app/incidents/:incidentId'].map(path =>
      <Route key={path} path={path} element={<Protected><Workspace /></Protected>} />)}
    <Route path="*" element={<main className="account"><h1>Page not found</h1><Link to="/">Go home</Link></main>} />
  </Routes></SessionProvider></BrowserRouter>;
}
