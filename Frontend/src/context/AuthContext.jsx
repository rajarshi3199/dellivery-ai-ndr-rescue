import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import apiClient from '../services/apiClient.js';

const STORAGE_KEY = 'dellivery_operator_session';

const DEFAULT_SESSION = {
  operatorId: 'ops-local',
  role: 'operator',
  apiKey: '',
  isEvaluator: false,
  readOnly: false,
};

function readStored() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULT_SESSION, ...JSON.parse(raw) } : DEFAULT_SESSION;
  } catch {
    return DEFAULT_SESSION;
  }
}

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readStored);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authError, setAuthError] = useState('');

  const verifyWithServer = useCallback(async (candidate) => {
    try {
      const headers = {};
      if (candidate.apiKey) headers.Authorization = `Bearer ${candidate.apiKey}`;
      if (candidate.operatorId) headers['x-operator-id'] = candidate.operatorId;
      if (candidate.role) headers['x-operator-role'] = candidate.role;
      const res = await apiClient.get('/auth/session', { headers });
      const serverSession = res.data?.session;
      if (serverSession) {
        const verified = {
          operatorId: candidate.operatorId || serverSession.id,
          role: serverSession.role,
          apiKey: candidate.apiKey || '',
          isEvaluator: Boolean(serverSession.isEvaluator),
          readOnly: Boolean(serverSession.readOnly),
        };
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(verified));
        setSession(verified);
      }
    } catch {
      // keep stored session for explicit error display on API calls
    }
  }, []);

  useEffect(() => {
    if (session.apiKey) {
      verifyWithServer(session);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSession = useCallback(
    async (next) => {
      const clean = {
        operatorId: String(next.operatorId || 'ops-local').trim(),
        role: String(next.role || 'operator').trim().toLowerCase(),
        apiKey: String(next.apiKey || '').trim(),
        isEvaluator: false,
        readOnly: String(next.role || '').trim().toLowerCase() === 'viewer',
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      setSession(clean);
      setAuthError('');
      setAuthModalOpen(false);
      await verifyWithServer(clean);
    },
    [verifyWithServer]
  );

  const clearApiKey = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY);
    setSession(DEFAULT_SESSION);
  }, []);

  const promptSignIn = useCallback((message = '') => {
    setAuthError(message);
    setAuthModalOpen(true);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        saveSession,
        clearApiKey,
        authModalOpen,
        setAuthModalOpen,
        authError,
        promptSignIn,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
