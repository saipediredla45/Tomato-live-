import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import { auth, logOut, signInWithGoogle } from '../lib/firebase';
import { apiClient, getApiErrorMessage, setAuthExpiredHandler } from '../lib/http';
import type {
  AuthUser,
  CustomerProfileData,
  ProfileUpdatePayload,
  RiderProfileData,
} from '../types';

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  user: AuthUser | null;
  customerProfile: CustomerProfileData | null;
  riderProfile: RiderProfileData | null;
  loading: boolean;
  signingIn: boolean;
  error: string | null;
  clearError: () => void;
  signIn: () => Promise<AuthUser | null>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<AuthUser | null>;
  updateProfile: (payload: ProfileUpdatePayload) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthMeResponse {
  user: AuthUser | null;
  customerProfile: CustomerProfileData | null;
  riderProfile: RiderProfileData | null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [customerProfile, setCustomerProfile] = useState<CustomerProfileData | null>(null);
  const [riderProfile, setRiderProfile] = useState<RiderProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clearError = useCallback(() => setError(null), []);

  const refreshProfile = useCallback(async (): Promise<AuthUser | null> => {
    await auth.authStateReady();
    if (!auth.currentUser) {
      setUser(null);
      setCustomerProfile(null);
      setRiderProfile(null);
      return null;
    }

    try {
      const res = await apiClient.get<AuthMeResponse>('/api/auth/me');
      setUser(res.data.user || null);
      setCustomerProfile(res.data.customerProfile || null);
      setRiderProfile(res.data.riderProfile || null);
      setError(null);
      return res.data.user || null;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to load your account profile.'));
      setUser(null);
      setCustomerProfile(null);
      setRiderProfile(null);
      return null;
    }
  }, []);

  useEffect(() => {
    setAuthExpiredHandler(() => {
      setUser(null);
      setCustomerProfile(null);
      setRiderProfile(null);
      setError('Your session expired. Please sign in again.');
      void logOut().catch(() => {
        // Ignore signOut failures while clearing an expired session
      });
    });
    return () => setAuthExpiredHandler(null);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        setUser(null);
        setCustomerProfile(null);
        setRiderProfile(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        await refreshProfile();
      } catch (err) {
        setError(getApiErrorMessage(err, 'Authentication check failed.'));
      } finally {
        setLoading(false);
      }
    });
    return () => unsub();
  }, [refreshProfile]);

  const signIn = useCallback(async (): Promise<AuthUser | null> => {
    setSigningIn(true);
    setError(null);
    try {
      await signInWithGoogle();
      return await refreshProfile();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') {
        setError('Sign-in popup was closed before completing login.');
      } else {
        setError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      }
      return null;
    } finally {
      setSigningIn(false);
    }
  }, [refreshProfile]);

  const signOut = useCallback(async (): Promise<void> => {
    setError(null);
    await logOut();
    setUser(null);
    setCustomerProfile(null);
    setRiderProfile(null);
  }, []);

  const updateProfile = useCallback(async (payload: ProfileUpdatePayload): Promise<void> => {
    try {
      const res = await apiClient.put<{
        user?: AuthUser;
        customerProfile?: CustomerProfileData;
      }>('/api/auth/profile', payload);
      if (res.data.user) setUser(res.data.user);
      if (res.data.customerProfile) setCustomerProfile(res.data.customerProfile);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Could not save your profile.'));
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      firebaseUser,
      user,
      customerProfile,
      riderProfile,
      loading,
      signingIn,
      error,
      clearError,
      signIn,
      signOut,
      refreshProfile,
      updateProfile,
    }),
    [
      firebaseUser,
      user,
      customerProfile,
      riderProfile,
      loading,
      signingIn,
      error,
      clearError,
      signIn,
      signOut,
      refreshProfile,
      updateProfile,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return ctx;
}
