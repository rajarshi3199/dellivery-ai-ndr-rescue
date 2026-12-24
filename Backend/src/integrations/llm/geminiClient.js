import { z } from 'zod';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export class LlmError extends Error {
  constructor(message, { code = 'LLM_ERROR', statusCode = null, retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.cause = cause;
  }
}

function sanitizeMessage(text, apiKey) {
  let out = String(text || 'LLM request failed');
  if (apiKey) {
    out = out.replaceAll(apiKey, '[REDACTED]');
  }
  return out;
}

export class GeminiClient {
  constructor({
    apiKey = env.LLM_API_KEY,
    model = env.LLM_MODEL,
    timeoutMs = env.LLM_TIMEOUT_MS,
    maxRetries = env.LLM_MAX_RETRIES,
    log = logger,
    fetchFn = fetch,
    sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}) {
    this.apiKey = String(apiKey || '').trim();
    this.model = String(model || 'gemini-3.5-flash-lite').trim();
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.log = log;
    this.fetchFn = fetchFn;
    this.sleepFn = sleepFn;
  }

  isConfigured() {
    return Boolean(this.apiKey && this.model);
  }

  async generateJson({ systemInstruction, contents, temperature = 0.2, schema = null }) {
    if (!this.apiKey) {
      throw new LlmError('LLM_API_KEY is not configured.', { code: 'LLM_CONFIG_ERROR' });
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const body = {
      ...(systemInstruction
        ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
        : {}),
      contents,
      generationConfig: {
        temperature,
        responseMimeType: 'application/json',
      },
    };

    let attempt = 0;
    while (true) {
      attempt += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        const rawText = await res.text();
        if (!res.ok) {
          let errMsg = `Gemini responded with HTTP ${res.status}`;
          try {
            const parsedErr = JSON.parse(rawText);
            errMsg = parsedErr?.error?.message || errMsg;
          } catch {
            // keep generic HTTP status message
          }
          const retryable = res.status === 429 || res.status >= 500;
          const llmErr = new LlmError(sanitizeMessage(errMsg, this.apiKey), {
            code: res.status === 401 || res.status === 403 ? 'LLM_AUTH_ERROR' : res.status === 404 ? 'LLM_MODEL_ERROR' : 'LLM_HTTP_ERROR',
            statusCode: res.status,
            retryable,
          });
          if (retryable && attempt <= this.maxRetries) {
            const retryAfterHeader = res.headers?.get?.('retry-after');
            let delayMs = 400 * 2 ** (attempt - 1);
            if (retryAfterHeader && Number.isFinite(Number(retryAfterHeader))) {
              delayMs = Math.max(delayMs, Math.ceil(Number(retryAfterHeader) * 1000));
            } else {
              const retryMatch = errMsg.match(/retry\s+in\s+([\d.]+)s/i);
              if (retryMatch) {
                delayMs = Math.min(35000, Math.max(delayMs, Math.ceil(Number(retryMatch[1]) * 1000)));
              }
            }
            this.log.warn(
              { integration: 'gemini', model: this.model, status: res.status, attempt, delayMs },
              'Retrying Gemini request'
            );
            await this.sleepFn(delayMs);
            continue;
          }
          throw llmErr;
        }

        const payload = JSON.parse(rawText);
        const text = payload?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim();

        if (!text) {
          throw new LlmError('Gemini returned an empty response.', { code: 'LLM_EMPTY_RESPONSE' });
        }

        const json = JSON.parse(text);
        const parsed = schema ? schema.parse(json) : json;
        const usage = {
          promptTokens: payload?.usageMetadata?.promptTokenCount || 0,
          outputTokens: payload?.usageMetadata?.candidatesTokenCount || 0,
        };

        this.log.info(
          { integration: 'gemini', model: this.model, attempt, ...usage },
          'Gemini structured generation succeeded'
        );

        return { data: parsed, usage, model: this.model };
      } catch (err) {
        if (err instanceof LlmError) throw err;
        if (err instanceof z.ZodError) {
          throw new LlmError(`Gemini response failed schema validation: ${err.message}`, {
            code: 'LLM_SCHEMA_ERROR',
            cause: err,
          });
        }
        const isTimeout = err?.name === 'AbortError';
        const retryable = isTimeout || err?.name === 'TypeError';
        if (retryable && attempt <= this.maxRetries) {
          const delayMs = 400 * 2 ** (attempt - 1);
          this.log.warn(
            { integration: 'gemini', model: this.model, attempt, delayMs, isTimeout },
            'Retrying Gemini request after network error'
          );
          await this.sleepFn(delayMs);
          continue;
        }
        throw new LlmError(sanitizeMessage(err?.message, this.apiKey), {
          code: isTimeout ? 'LLM_TIMEOUT' : 'LLM_NETWORK_ERROR',
          retryable,
          cause: err,
        });
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

export const defaultGeminiClient = new GeminiClient();
