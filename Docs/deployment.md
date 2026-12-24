# Deployment Guide — Dellivery AI NDR Rescue Platform

This guide covers deploying the **Backend** to **Render**, the **Frontend** to **Vercel**, and connecting **MongoDB Atlas**. Never commit `.env` files or real credentials to Git.

## Architecture

- **Backend (Render Web Service):** Node.js + Express (`Backend/`), `npm start` (`node src/server.js`), health check `/api/health`.
- **Frontend (Vercel Static SPA):** React + Vite (`Frontend/`), `npm run build` -> `dist/`, SPA rewrite configured in `Frontend/vercel.json`.
- **Database (MongoDB Atlas):** `mongodb+srv://` TLS connection string with least-privilege DB user and restricted network access.

## Required Production Environment Variables (Render)

| Variable | Production Value / Requirement | Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Hard-blocks voice test mode & enforces fail-closed operator auth |
| `OPERATOR_API_KEY` | Strong random secret | Required — backend returns HTTP `503` in production if unset |
| `MONGODB_URI` | `mongodb+srv://...` | MongoDB Atlas URI for `dellivery_ndr_rescue` |
| `TMS_BASE_URL` | `https://d2fx6o52qv8n2b.cloudfront.net` | Verified Dellivery TMS endpoint |
| `TMS_API_KEY` | Tenant bearer key | Secret — never expose to frontend |
| `LLM_API_KEY` | Gemini API key | Secret — never expose to frontend |
| `LLM_MODEL` | `gemini-3.5-flash-lite` | Verified active model |
| `CORS_ORIGIN` | `https://<your-app>.vercel.app` | Exact frontend origin (comma-separated if multiple) |
| `ENABLE_EVAL_ENDPOINTS` | `false` | Must stay disabled in production |
| `ALLOW_VOICE_TEST_MODE` | `false` | Also hard-blocked by code whenever `NODE_ENV=production` |
| `ENABLE_REMINDER_WORKER` | `true` | Background single-reminder worker |
| `ENABLE_MOCK_VOICE_FOLLOWUP` | `true` | Mock-only provider (`MockVoiceProvider`); no real telephony |

## Frontend Environment Variable (Vercel)

| Variable | Production Value |
| :--- | :--- |
| `VITE_API_BASE_URL` | `https://<your-render-service>.onrender.com/api` |

> Never put `OPERATOR_API_KEY`, `TMS_API_KEY`, `LLM_API_KEY`, or `MONGODB_URI` into Vercel variables.

## Render Setup

1. Create a **New Web Service** connected to your Git repository (or Blueprint using root `render.yaml`).
2. Confirm settings:
   - **Root Directory:** `Backend`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
3. Fill every `sync: false` secret variable in the Render dashboard (`MONGODB_URI`, `TMS_API_KEY`, `LLM_API_KEY`, `OPERATOR_API_KEY`, `CORS_ORIGIN`).

## Vercel Setup

1. Import the Git repository in Vercel.
2. Set **Root Directory** to `Frontend`.
3. Confirm settings (`Frontend/vercel.json` is auto-detected):
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Add `VITE_API_BASE_URL` pointing to your Render backend URL ending in `/api`.
5. Redeploy if `VITE_API_BASE_URL` is changed (Vite bakes `VITE_*` variables at build time).

## MongoDB Atlas Checklist

1. Create a cluster (e.g., M0 free tier for demo/staging or dedicated tier for production).
2. Create a database user with `readWrite` role on `dellivery_ndr_rescue` only.
3. Restrict Network Access to Render's outbound IPs (avoid leaving `0.0.0.0/0` open permanently in real production).
4. Copy the `mongodb+srv://` URI into Render's `MONGODB_URI` variable.

## Post-Deploy Verification

1. `GET https://<render-url>/api/health` returns `status: "ok"`, `environment: "production"`, `database.state: "connected"`, `evaluationEndpointsEnabled: false`.
2. Unauthenticated `GET https://<render-url>/api/metrics/overview` returns HTTP `401`.
3. Open `https://<vercel-url>` and sign in via the Operator Auth prompt using your `OPERATOR_API_KEY`.
4. Note: `POST /api/voice-calls/mock` with `testMode: true` returns HTTP `403` in production.
5. Note: `GET /api/metrics/evaluation-summary` requires `Evaluation/Results/eval-summary.json` to exist on disk; if Render `rootDir` is `Backend`, check whether the repository checkout preserves `../Evaluation/Results/eval-summary.json` (it does on standard Render Git deploys).
