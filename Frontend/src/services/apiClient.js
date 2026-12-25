import axios from 'axios';
import { resolveApiBaseUrl } from '../utils/apiUrl.js';
import {
  applySessionHeaders,
  getOrCreateDemoSessionId,
  readStoredSession,
  resolveDemoRequestUrl,
  rotateDemoSessionId,
  setHeader,
  stripAuthHeaders,
  stripDemoSessionHeader,
} from '../utils/authSession.js';

const baseURL = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

const apiClient = axios.create({
  baseURL,
  timeout: 20000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use((config) => {
  const session = readStoredSession();
  const skipDemoPrefix = Boolean(config._skipDemoPrefix);
  const rawUrl = String(config.url || '');
  const isExplicitDemoUrl = rawUrl === '/demo' || rawUrl.startsWith('/demo/');
  const isDemo = (!session.apiKey && !skipDemoPrefix) || isExplicitDemoUrl || Boolean(config._attachDemoSession);

  config.url = resolveDemoRequestUrl(rawUrl, { isDemo: !session.apiKey && !skipDemoPrefix, skipDemoPrefix });

  if (isDemo) {
    config.headers = stripAuthHeaders(config.headers || {});
    setHeader(config.headers, 'X-Demo-Session-Id', getOrCreateDemoSessionId());
  } else {
    config.headers = stripDemoSessionHeader(config.headers || {});
    config.headers = applySessionHeaders(config.headers || {}, session);
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 410 && error?.response?.data?.code === 'DEMO_SESSION_EXPIRED') {
      rotateDemoSessionId();
    }
    return Promise.reject(error);
  }
);

export function extractApiError(err) {
  return (
    err?.response?.data?.message ||
    err?.message ||
    'Request failed. Please check backend connectivity.'
  );
}

export default apiClient;
