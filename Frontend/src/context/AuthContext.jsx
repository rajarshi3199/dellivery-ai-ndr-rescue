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
  sessionsMatch,
  writeStoredSession,
} from '../utils/authSession.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(readStoredSession);
  const [authVersion, setAuthVersion] = useState(0);
  const [verifying, setVerifying] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authError, setAuthError] = useState('');

  // Monotonic sequence prevents out-of-order /auth/session responses from overwriting newer state.
  const verifySeqRef = useRef(0);
  // Kept synchronously in sync with session mutations to ignore stale pre-login 401 errors.
  const currentApiKeyRef = useRef(session.apiKey);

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
        const res = await apiClient.get('/auth/session', {
          headers: buildAuthHeaders(candidate),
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
          // Avoid remounting the active page on refresh when the restored session matches server truth.
          // If the server changed role/isEvaluator/readOnly (e.g. tampered storage), enforce & reload.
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
          // Clear expired/revoked keys on mount refresh, but preserve stored session on transient 5xx/cold-start errors.
          if (status === 401) {
            commitSession({ ...DEFAULT_SESSION }, { bumpVersion: true });
            setAuthError('Your saved session is no longer valid. Please sign in again.');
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

  // Restore and verify stored session on initial mount (browser refresh).
  useEffect(() => {
    const stored = readStoredSession();
    if (stored.apiKey) {
      verifyWithServer(stored, { isMountCheck: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Verifies credentials against GET /api/auth/session BEFORE persisting,
   * updating React state, closing the modal, or triggering dashboard reload.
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

  const promptSignIn = useCallback((message = '', error = null) => {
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
        authVersion,
        verifying,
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
