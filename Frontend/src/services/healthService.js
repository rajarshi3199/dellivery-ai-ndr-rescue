import apiClient from './apiClient.js';

export async function fetchHealthStatus() {
  const response = await apiClient.get('/health');
  return response.data;
}
