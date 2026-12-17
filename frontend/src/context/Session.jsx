import { createContext, useContext, useEffect, useState } from 'react';
import { api, refreshSession, setAccessToken } from '../api/client.js';

const Session = createContext(null);

export function SessionProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  function clear() {
    setAccessToken(undefined);
    setUser(null);
  }
  useEffect(() => {
    let active = true;
    window.addEventListener('pulseops:signed-out', clear);
    refreshSession().then(session => { if (active) setUser(session.user); })
      .catch(() => {}).finally(() => { if (active) setLoading(false); });
    return () => { active = false; window.removeEventListener('pulseops:signed-out', clear); };
  }, []);

  async function signIn(mode, fields) {
    const { data } = await api.post(`/auth/${mode}`, fields);
    setAccessToken(data.data.accessToken);
    setUser(data.data.user);
  }

  async function signOut() {
    await api.post('/auth/logout');
    clear();
  }

  return <Session.Provider value={{ user, setUser, loading, signIn, signOut, clear }}>{children}</Session.Provider>;
}

export function useSession() { return useContext(Session); }
