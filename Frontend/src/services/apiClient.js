import axios from 'axios';
import { resolveApiBaseUrl } from '../utils/apiUrl.js';
import { applySessionHeaders, readStoredSession } from '../utils/authSession.js';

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
  config.headers = applySessionHeaders(config.headers || {}, session);
  return config;
});

export function extractApiError(err) {
  return (
    err?.response?.data?.message ||
    err?.message ||
    'Request failed. Please check backend connectivity.'
  );
}

export default apiClient;
