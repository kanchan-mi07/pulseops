import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  withCredentials: true,
  timeout: 15000,
});
let accessToken;
let refreshing;
export function setAccessToken(token) { accessToken = token; }
export function getAccessToken() { return accessToken; }

export async function refreshSession() {
  const rotate = async () => {
    const { data } = await api.post('/auth/refresh');
    setAccessToken(data.data.accessToken);
    return data.data;
  };
  refreshing ??= (navigator.locks ? navigator.locks.request('pulseops-session-refresh', rotate) : rotate())
    .finally(() => { refreshing = undefined; });
  return refreshing;
}

api.interceptors.request.use(config => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});
api.interceptors.response.use(response => response, async error => {
  const { config, response } = error;
  if (response?.status !== 401 || !config || config.url.startsWith('/auth/') || config.retried) throw error;
  config.retried = true;
  try {
    await refreshSession();
  } catch {
    setAccessToken(undefined);
    window.dispatchEvent(new Event('pulseops:signed-out'));
    throw error;
  }
  return api(config);
});

export function message(error) {
  return error.response?.data?.error?.message ?? 'PulseOps could not reach the server. Try again.';
}
