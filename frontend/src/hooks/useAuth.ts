import { useSyncExternalStore } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { authApi } from '@/services/auth.service';
import {
  disableDemoMode,
  isDemoModeActive,
  subscribeDemoMode,
} from '@/services/demoAdapter';

export const AUTH_QUERY_KEY = ['auth', 'me'] as const;

export function useDemoMode(): boolean {
  return useSyncExternalStore(subscribeDemoMode, isDemoModeActive, () => false);
}

export function useMe() {
  return useQuery({
    queryKey: AUTH_QUERY_KEY,
    queryFn: authApi.getMe,
    retry: false,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: authApi.login,
    onSuccess: ({ token }) => {
      localStorage.setItem('token', token);
      qc.invalidateQueries({ queryKey: AUTH_QUERY_KEY });
      navigate('/dashboard');
    },
  });
}

export function useDemoLogin() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: authApi.loginDemo,
    onSuccess: ({ token }) => {
      localStorage.setItem('token', token);
      qc.invalidateQueries({ queryKey: AUTH_QUERY_KEY });
      navigate('/dashboard');
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: authApi.logout,
    onSettled: () => {
      localStorage.removeItem('token');
      disableDemoMode();
      qc.clear();
      navigate('/login');
    },
  });
}
