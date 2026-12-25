import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import apiClient, { extractApiError } from '../services/apiClient.js';
import {
  DEFAULT_SESSION,
  buildAuthHeaders,
  buildCandidateSession,
  buildVerifiedSession,
  isStaleAuthResponse,
  readStoredSession,
  removeStoredSession,
  rotateDemoSessionId,
  sessionsMatch,
  writeStoredSession,
} from '../utils/authSession.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readStoredSession);
  const [authVersion, setAuthVersion] = useState(0);
  const [verifying, setVerifying] = useState(false);
  const [resettingDemo, setResettingDemo] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authError, setAuthError] = useState('');

  // Monotonic sequence prevents out-of-order /auth/session responses from overwriting newer state.
  const verifySeqRef = useRef(0);
  // Kept synchronously in sync with session mutations to ignore stale pre-login 401 errors.
  const currentApiKeyRef = useRef(session.apiKey);

  // Public Hackathon Demo Mode is active whenever no production API key is stored.
  const isDemoMode = !session.apiKey;

  const commitSession = useCallback((next, { bumpVersion = false } = {}) => {
    currentApiKeyRef.current = next.apiKey || '';
    if (next.apiKey) {
      writeStoredSession(next);
    } else {
      removeStoredSession();
    }
    setSession(next);
    if (bumpVersion) {
      setAuthVersion((v) => v + 1);
    }
  }, []);

  const verifyWithServer = useCallback(
    async (candidate, { isMountCheck = false } = {}) => {
      const seq = ++verifySeqRef.current;
      setVerifying(true);
      try {
        // Always bypass demo prefix so production keys verify against real /api/auth/session.
        const res = await apiClient.get('/auth/session', {
          headers: buildAuthHeaders(candidate),
          _skipDemoPrefix: true,
        });
        if (seq !== verifySeqRef.current) {
          return { ok: false, stale: true };
        }
        const serverSession = res.data?.session;
        if (!serverSession) {
          throw new Error('Unexpected authentication response from server.');
        }
        const verified = buildVerifiedSession(candidate, serverSession);
        if (isMountCheck) {
          if (!sessionsMatch(candidate, verified)) {
            commitSession(verified, { bumpVersion: true });
          }
        } else {
          commitSession(verified, { bumpVersion: true });
        }
        return { ok: true, session: verified };
      } catch (err) {
        if (seq !== verifySeqRef.current) {
          return { ok: false, stale: true };
        }
        const status = err?.response?.status;
        if (isMountCheck) {
          if (status === 401) {
            commitSession({ ...DEFAULT_SESSION }, { bumpVersion: true });
            setAuthError('Your saved production session is no longer valid. Returned to Hackathon Demo Mode.');
            setAuthModalOpen(true);
          }
          return { ok: false, error: extractApiError(err) };
        }
        const message =
          status === 401
            ? 'Invalid access key. Please check your OPERATOR_API_KEY or EVALUATOR_API_KEY.'
            : extractApiError(err);
        return { ok: false, error: message };
      } finally {
        if (seq === verifySeqRef.current) {
          setVerifying(false);
        }
      }
    },
    [commitSession]
  );

  // Restore and verify stored production session on initial mount (browser refresh).
  // When no key is stored, Hackathon Demo Mode starts immediately without requiring login.
  useEffect(() => {
    const stored = readStoredSession();
    if (stored.apiKey) {
      verifyWithServer(stored, { isMountCheck: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Verifies credentials against real GET /api/auth/session BEFORE persisting,
   * updating React state, switching out of Demo Mode, closing the modal, or reloading.
   */
  const saveSession = useCallback(
    async (next) => {
      const candidate = buildCandidateSession(next);
      setAuthError('');
      const result = await verifyWithServer(candidate, { isMountCheck: false });
      if (result.ok) {
        setAuthError('');
        setAuthModalOpen(false);
      } else if (!result.stale && result.error) {
        setAuthError(result.error);
      }
      return result;
    },
    [verifyWithServer]
  );

  const clearApiKey = useCallback(() => {
    verifySeqRef.current += 1;
    setVerifying(false);
    setAuthError('');
    commitSession({ ...DEFAULT_SESSION }, { bumpVersion: true });
  }, [commitSession]);

  const resetDemo = useCallback(async () => {
    if (!isDemoMode) return;
    setResettingDemo(true);
    try {
      await apiClient.post('/demo/reset', {}, { _skipDemoPrefix: true, _attachDemoSession: true });
      setAuthVersion((v) => v + 1);
    } catch (err) {
      if (err?.response?.status === 410) {
        rotateDemoSessionId();
        setAuthVersion((v) => v + 1);
      }
    } finally {
      setResettingDemo(false);
    }
  }, [isDemoMode]);

  const promptSignIn = useCallback((message = '', error = null) => {
    // Never pop up a login modal while the evaluator is in public Hackathon Demo Mode.
    if (!currentApiKeyRef.current) return;
    if (error && isStaleAuthResponse(error, currentApiKeyRef.current)) {
      return;
    }
    setAuthError(message);
    setAuthModalOpen(true);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        isDemoMode,
        authVersion,
        verifying,
        resettingDemo,
        resetDemo,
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
