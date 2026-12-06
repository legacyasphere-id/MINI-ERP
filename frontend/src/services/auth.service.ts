import axios from 'axios';
import { apiClient } from './api';
import {
  classifyLoginError,
   DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  demoAdapter,
  disableDemoMode,
  enableDemoMode,
  isDemoCredentials,
  isEnvDemoMode,
} from './demoAdapter';
import type { User } from '@/types/user.types';

interface LoginInput {
  email: string;
  password: string;
}

interface AuthResponse {
  token: string;
  user: User;
}

export const authApi = {
  login: async (data: LoginInput): Promise<AuthResponse> => {
    if (isEnvDemoMode()) {
      enableDemoMode();
      const res = await apiClient.post<AuthResponse>('/auth/login', data, {
        adapter: demoAdapter,
      });
      return res.data;
    }

    try {
      const res = await apiClient.post<AuthResponse>('/auth/login', data, {
        adapter: axios.defaults.adapter,
        headers: { 'X-Bypass-Demo': '1' },
      });
      disableDemoMode();
      return res.data;
    } catch (err) {
      if (
        classifyLoginError(err) === 'service_unavailable' &&
        isDemoCredentials(data.email, data.password)
      ) {
        enableDemoMode();
        const demoRes = await apiClient.post<AuthResponse>('/auth/login', data, {
          adapter: demoAdapter,
        });
        return demoRes.data;
      }
      throw err;
    }
  },

  loginDemo: async (): Promise<AuthResponse> => {
    enableDemoMode();
    const res = await apiClient.post<AuthResponse>(
      '/auth/login',
      { email: DEMO_ADMIN_EMAIL, password: DEMO_ADMIN_PASSWORD },
      { adapter: demoAdapter }
    );
    return res.data;
  },

  logout: () =>
    apiClient.post('/auth/logout').then((r) => r.data),

  getMe: () =>
    apiClient.get<User>('/auth/me').then((r) => r.data),
};
