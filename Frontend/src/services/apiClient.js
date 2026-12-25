import axios from 'axios';
import { resolveApiBaseUrl } from '../utils/apiUrl.js';

const baseURL = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);
const STORAGE_KEY = 'dellivery_operator_session';

const apiClient = axios.create({
  baseURL,
  timeout: 20000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use((config) => {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const session = JSON.parse(raw);
      if (session.apiKey) {
        config.headers.Authorization = `Bearer ${session.apiKey}`;
      }
      if (session.operatorId) {
        config.headers['x-operator-id'] = session.operatorId;
      }
      if (session.role) {
        config.headers['x-operator-role'] = session.role;
      }
    }
  } catch {
    // ignore storage read errors
  }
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
