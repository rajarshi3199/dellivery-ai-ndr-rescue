import { createContext, useCallback, useContext, useState } from 'react';

const STORAGE_KEY = 'dellivery_operator_session';

function readStored() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : { operatorId: 'ops-local', role: 'operator', apiKey: '' };
  } catch {
    return { operatorId: 'ops-local', role: 'operator', apiKey: '' };
  }
}

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readStored);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authError, setAuthError] = useState('');

  const saveSession = useCallback((next) => {
    const clean = {
      operatorId: String(next.operatorId || 'ops-local').trim(),
      role: String(next.role || 'operator').trim().toLowerCase(),
      apiKey: String(next.apiKey || '').trim(),
    };
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    setSession(clean);
    setAuthError('');
    setAuthModalOpen(false);
  }, []);

  const clearApiKey = useCallback(() => {
    const next = { operatorId: 'ops-local', role: 'operator', apiKey: '' };
    sessionStorage.removeItem(STORAGE_KEY);
    setSession(next);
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
