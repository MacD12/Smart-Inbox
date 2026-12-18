const TOKEN_KEY = 'smartInboxToken';

export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-admin-token': getToken() },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.issues?.map((i) => i.message).join(', ');
    throw new ApiError(res.status, detail || data.error || `Request failed (${res.status})`);
  }
  return data;
}

/** Live updates from the server (Server-Sent Events). Returns an unsubscribe function. */
export function subscribe(onEvent) {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(getToken())}`);
  const handler = (type) => (e) => onEvent(type, JSON.parse(e.data));
  es.addEventListener('conversation.updated', handler('conversation.updated'));
  es.addEventListener('alert', handler('alert'));
  es.addEventListener('channels.updated', handler('channels.updated'));
  es.addEventListener('ai.status', handler('ai.status'));
  return () => es.close();
}
