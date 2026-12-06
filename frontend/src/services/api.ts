import axios from 'axios';
import { API_BASE_URL } from '@/lib/constants';
import {
  demoAdapter,
  disableDemoMode,
  isDemoModeActive,
  shouldRedirectOn401,
} from './demoAdapter';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  if (!config.adapter && isDemoModeActive()) {
    config.adapter = demoAdapter;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
      if (shouldRedirectOn401(error.config?.url, pathname)) {
        localStorage.removeItem('token');
        disableDemoMode();
        if (typeof window !== 'undefined') {
          window.location.href = '/login';
        }
      }
    }
    return Promise.reject(error);
  }
);
