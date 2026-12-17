import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { Brand } from '../components/Brand.jsx';
import { Field, Form } from '../components/Form.jsx';
import { GoogleAccess, googleFeedback } from '../components/GoogleAccess.jsx';
import { useSession } from '../context/Session.jsx';

const titles = { login: 'Sign in', register: 'Create your account', 'forgot-password': 'Reset your password', 'reset-password': 'Choose a new password' };

function returnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/app';
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || !/^\/(?:app(?:\/|$)|invite$)/.test(url.pathname)) return '/app';
    return url.pathname + url.search + url.hash;
  } catch { return '/app'; }
}

export function Account({ mode }) {
  const session = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const fragment = new URLSearchParams(location.hash.slice(1));
  const token = fragment.get('token');
  const signingIn = mode === 'login' || mode === 'register';
  const params = new URLSearchParams(location.search);
  const destination = returnPath(location.state?.returnTo ?? fragment.get('returnTo'));
  if (session.user && signingIn) return <Navigate to={destination} replace />;

  async function submit(fields) {
    if (signingIn) {
      await session.signIn(mode, fields);
      navigate(destination, { replace: true });
      return;
    }
    await api.post(`/auth/${mode}`, mode === 'reset-password' ? { ...fields, token } : fields);
    if (mode === 'reset-password') session.clear();
  }

  return <main className="account"><Brand />
    <section className="panel"><h1>{titles[mode]}</h1>
      {mode === 'forgot-password' && <p className="muted">Enter your account email to request a reset link.</p>}
      {googleFeedback(params.get('google')) && <p role="alert" className="error">{googleFeedback(params.get('google'))}</p>}
      {mode === 'reset-password' && !token ? <p role="alert">Open the link from your password reset email.</p> :
        <Form key={mode} action={submit} label={titles[mode]}
          success={mode === 'forgot-password' ? 'If the account exists, a reset link will be sent.' :
            mode === 'reset-password' ? 'Password updated. You can sign in with your new password.' : undefined}>
          {mode === 'register' && <Field label="Name" name="name" autoComplete="name" minLength={2} maxLength={80} />}
          {mode !== 'reset-password' && <Field label="Email" name="email" type="email" autoComplete="email" />}
          {mode !== 'forgot-password' && <Field label="Password" name="password" type="password" minLength={12}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />}
        </Form>}
      {signingIn && <GoogleAccess returnTo={destination} />}
      <div className="account-links">
        {mode === 'login' ? <>
          <Link to="/forgot-password">Forgot password?</Link>
          <Link to="/register" state={{ returnTo: destination }}>Create an account</Link>
        </> : <Link to="/login" state={{ returnTo: destination }}>Sign in</Link>}
      </div>
    </section>
  </main>;
}

export function Invite() {
  const location = useLocation();
  const navigate = useNavigate();
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  return <main className="account"><section className="panel"><h1>Join your organization</h1>
    {token ? <Form label="Accept invitation" action={async () => {
      const { data } = await api.post('/invitations/accept', { token });
      localStorage.setItem('pulseops.organization', data.data.organizationId);
      navigate('/app', { replace: true });
    }} /> : <p role="alert">Open the invitation link from your email.</p>}
  </section></main>;
}
