import { useCallback, useState } from 'react';
import { api, message } from '../api/client.js';
import { useResource } from '../hooks/useResource.js';

const reasons = {
  cancelled: 'Google sign-in was cancelled.',
  invalid: 'This Google sign-in request expired. Start again.',
  unavailable: 'Google sign-in could not be completed. Try again.',
  link_required: 'This email already has a PulseOps account. Sign in with your password, then connect Google in Profile.',
  identity: 'Choose a verified Gmail or Google Workspace account.',
  email_mismatch: 'Choose the Google account with your PulseOps email address.',
  already_linked: 'A Google account is already connected.',
  expired: 'Your session expired. Sign in again to connect Google.',
};
export const googleFeedback = code => reasons[code];

export function GoogleAccess({ link = false, connected = false, returnTo }) {
  const request = useCallback(options => api.get('/auth/options', options), []);
  const result = useResource('auth-options', request);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function openGoogle() {
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post(link ? '/auth/google/link' : '/auth/google/start', link ? {} : { returnTo });
      window.location.assign(data.data.url);
    } catch (error) {
      setError(message(error));
      setBusy(false);
    }
  }

  if (connected) return <p className="success">Google sign-in connected.</p>;
  if (!result.data && !result.error) return null;
  if (result.error) return <p className="error" role="alert">{result.error} <button type="button" className="secondary" onClick={result.reload}>Retry</button></p>;
  if (!result.data.google && !link) return null;
  return <div className={link ? 'google-profile' : 'google-access'}>
    {result.data.google ? <button type="button" className="secondary google-button" disabled={busy} onClick={openGoogle}>
      {busy ? 'Opening Google…' : link ? 'Connect Google' : 'Continue with Google'}
    </button> : <p className="muted">Google sign-in is currently unavailable.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
