import { createContext, useCallback, useContext } from 'react';

const OPEN_SESSION = {
  operatorId: 'operator',
  role: 'operator',
  apiKey: '',
  isEvaluator: false,
  readOnly: false,
};

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const noop = useCallback(() => {}, []);
  const saveSession = useCallback(async () => ({ ok: true, session: OPEN_SESSION }), []);

  return (
    <AuthContext.Provider
      value={{
        session: OPEN_SESSION,
        isDemoMode: false,
        authVersion: 0,
        verifying: false,
        resettingDemo: false,
        resetDemo: noop,
        saveSession,
        clearApiKey: noop,
        authModalOpen: false,
        setAuthModalOpen: noop,
        authError: '',
        promptSignIn: noop,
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
