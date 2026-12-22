import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { auth } from './firebase';

type RetryableConfig = InternalAxiosRequestConfig & { _retry?: boolean };
type AuthExpiredHandler = () => void;

let authExpiredHandler: AuthExpiredHandler | null = null;

export function setAuthExpiredHandler(handler: AuthExpiredHandler | null): void {
  authExpiredHandler = handler;
}

/**
 * Shared Axios API client with automatic Firebase ID token attachment,
 * single force-refresh retry on expired 401 tokens, and normalized error messages.
 */
export const apiClient = axios.create({
  baseURL: '',
  timeout: 20_000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use(async (config) => {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (user && !config.headers.Authorization) {
    const token = await user.getIdToken();
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (error instanceof AxiosError && error.response?.status === 401 && error.config) {
      const originalRequest = error.config as RetryableConfig;
      const user = auth.currentUser;

      if (!originalRequest._retry && user) {
        originalRequest._retry = true;
        try {
          const freshToken = await user.getIdToken(true);
          originalRequest.headers.Authorization = `Bearer ${freshToken}`;
          return await apiClient.request(originalRequest);
        } catch {
          authExpiredHandler?.();
          return Promise.reject(error);
        }
      }

      if (user) {
        authExpiredHandler?.();
      }
    }
    return Promise.reject(error);
  },
);

export function isUnauthorizedError(error: unknown): boolean {
  return error instanceof AxiosError && (error.response?.status === 401 || error.response?.status === 403);
}

export function isNetworkError(error: unknown): boolean {
  return error instanceof AxiosError && !error.response;
}

export function getApiErrorMessage(
  error: unknown,
  fallback = 'Request failed. Please try again.',
): string {
  if (error instanceof AxiosError) {
    if (error.code === 'ECONNABORTED') {
      return 'Request timed out. Please check your connection and try again.';
    }
    if (!error.response) {
      return 'Network error. Please verify your internet connection and try again.';
    }
    const status = error.response.status;
    const data = error.response.data as
      | { error?: string | { message?: string; code?: string }; message?: string }
      | undefined;

    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error;
    }
    if (typeof data?.error === 'object' && data.error?.message?.trim()) {
      return data.error.message;
    }
    if (typeof data?.message === 'string' && data.message.trim()) {
      return data.message;
    }
    if (status === 401) {
      return 'Your session has expired. Please sign in again.';
    }
    if (status === 403) {
      return 'You do not have permission to perform this action.';
    }
    if (status >= 500) {
      return 'Server error. Please try again shortly.';
    }
    if (error.message) return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}
