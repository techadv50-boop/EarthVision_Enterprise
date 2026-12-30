import { create } from 'zustand';
import { authApi } from '@/services/api';
import { clearAccountSession } from '@/satpass/sharedDrawings';

export interface User {
  id: number;
  email: string;
  username: string;
  full_name?: string;
  organization?: string;
  is_active: boolean;
  is_superuser: boolean;
  roles: string[];
  blocked_features?: string[];
}

export function isCitationAdmin(user: User | null | undefined): boolean {
  if (!user) return false;
  return Boolean(user.is_superuser || (user.roles || []).includes('admin'));
}

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  fetchUser: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isAuthenticated: !!localStorage.getItem('access_token'),
  isLoading: !!localStorage.getItem('access_token'),

  login: async (username, password) => {
    set({ isLoading: true });
    try {
      const { data } = await authApi.login(username, password);
      localStorage.setItem('access_token', data.access_token);
      localStorage.setItem('refresh_token', data.refresh_token);
      const { data: user } = await authApi.me();
      set({ user, isAuthenticated: true, isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  logout: () => {
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    clearAccountSession();
    set({ user: null, isAuthenticated: false });
  },

  fetchUser: async () => {
    if (!localStorage.getItem('access_token')) {
      set({ user: null, isAuthenticated: false, isLoading: false });
      return;
    }
    const quiet = Boolean(useAuthStore.getState().user);
    if (!quiet) set({ isLoading: true });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const { data } = await authApi.me();
        set({ user: data, isAuthenticated: true, isLoading: false });
        return;
      } catch (error) {
        const status = (error as { response?: { status?: number } }).response?.status;
        if (!localStorage.getItem('access_token')) {
          set({ user: null, isAuthenticated: false, isLoading: false });
          return;
        }
        if (status === 401) {
          set({ isAuthenticated: true, isLoading: false });
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
    }
    set({ isAuthenticated: !!localStorage.getItem('access_token'), isLoading: false });
  },
}));
