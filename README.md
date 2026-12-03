# Naviq

**Naviq** is an independent AI-powered browser automation platform built as a Chrome Extension (Manifest V3). It is designed to let users provide natural-language instructions so an AI agent can autonomously interact with websites, navigate pages, extract information, fill forms, recover from errors, and complete workflows with human approval.

> **Current Status:** Phase 2 Complete (Chrome Extension) + Phase 3.1–3.4 Complete (Express Backend, MongoDB Atlas, Socket.IO, Extension ↔ Backend Integration).

## Project Structure

```text
naviq/
├── extension/
│   ├── public/
│   │   └── manifest.json                  # Manifest V3 config (activeTab, scripting)
│   ├── src/
│   │   ├── background/
│   │   │   ├── serviceWorker.js           # Stateless MV3 message router
│   │   │   ├── tabManager.js              # Tab creation & content script injection
│   │   │   └── navigationManager.js       # Safe navigate, back, forward, reload & lifecycle
│   │   ├── content/
│   │   │   ├── contentScript.js           # Self-contained content script entry
│   │   │   ├── domUtils.js                # Visibility, enabled, & label helpers
│   │   │   ├── domInspector.js            # Read-only DOM extraction
│   │   │   ├── elementIdentifier.js       # Deterministic selector priority strategy
│   │   │   ├── elementRegistry.js         # WeakRef + TTL element reference registry
│   │   │   ├── interactiveDetector.js     # Interactive element classification
│   │   │   ├── targetResolver.js          # Scoring, contradiction & ambiguity engine
│   │   │   ├── actionValidator.js         # Schema, safety, & duplicate-action checks
│   │   │   ├── actionVerifier.js          # Post-action state verification
│   │   │   └── actionExecutor.js          # Click, type, clear, focus, scroll executor
│   │   ├── services/
│   │   │   └── browserMessaging.js        # Popup-to-background messaging client
│   │   ├── shared/
│   │   │   └── messages.js                # Shared message types & response helpers
│   │   ├── components/
│   │   │   ├── Header.jsx
│   │   │   ├── Footer.jsx
│   │   │   ├── InspectionSummary.jsx
│   │   │   ├── InteractiveElementsPanel.jsx
│   │   │   ├── TargetResolverPanel.jsx
│   │   │   └── ActionExecutorPanel.jsx
│   │   ├── popup/
│   │   │   ├── Popup.jsx
│   │   │   └── popup.css
│   │   └── main.jsx
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
├── .gitignore
└── README.md
```

## Prerequisites

- **Node.js** (v18+ recommended; verified with v24.12.0)
- **npm** (v9+ recommended; verified with v11.6.2)
- **Google Chrome** (or any Chromium-based browser supporting Manifest V3)

## Installation, Tests & Build

```bash
cd extension
npm install
npm test
npm run build
```

For popup UI development:

```bash
cd extension
npm run dev
```

## Backend Setup (`backend/`)

### Prerequisites
- **Node.js** `>= 20.0.0` (verified with `v24.12.0`)
- **npm** `>= 9` (verified with `11.6.2`)

### Installation & Environment

```bash
cd backend
npm install
cp .env.example .env
```

Environment variables (`backend/.env`):
- `PORT` (default `5000`)
- `NODE_ENV` (`development` | `test` | `production`)
- `CLIENT_ORIGIN` (comma-separated CORS allowlist; add `chrome-extension://<your-extension-id>` when integrating the extension)
- `MONGODB_URI` (required at server startup; configure your local MongoDB Atlas SRV connection string in `backend/.env` — never commit real credentials)

### MongoDB Atlas Setup

1. Create or open your MongoDB Atlas cluster and obtain the Node.js connection string (`mongodb+srv://...`).
2. Copy `backend/.env.example` to `backend/.env` and set `MONGODB_URI`.
3. Ensure your local IP is allowlisted in Atlas Network Access.
4. Start the backend (`npm run dev` or `npm start`); the HTTP server will start only after MongoDB connects.

### Commands

```bash
cd backend
npm run dev     # Development server with nodemon
npm start       # Production startup (node src/server.js)
npm test        # Run backend unit & HTTP tests
```

### Health Endpoints

- `GET /api/health` — Returns backend liveness status, environment, and timestamp.
- `GET /api/health/ready` — Returns HTTP `200` when server, MongoDB, and Socket.IO are all ready, or HTTP `503` if MongoDB or Socket.IO is unavailable.

### Socket.IO Real-Time Infrastructure

- Attached to the Express HTTP server (`backend/src/sockets/socketServer.js`) using the shared explicit CORS allowlist.
- **Events:**
  - Client → Server: `client:ping`, `client:join-session`, `client:leave-session`
  - Server → Client: `server:connected`, `server:pong`, `server:error`, `session:joined`, `session:left`
- **Development-only session isolation:** `sessionId` values (`4–64` alphanumeric/`_`/`-` chars) isolate rooms for development testing only and are **not** authentication or ownership proof (user auth is deferred to a later phase).
- **Test client:** Start the backend (`npm run dev` or `npm start`), then run `node scripts/socketTestClient.js` inside `backend/` to verify connect, ping/pong, join, invalid-session error, leave, and disconnect.

## Loading & Testing in Chrome

1. Run `npm run build` inside `extension/` to generate `extension/dist/`.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `d:\naviq\extension\dist` (or click **Reload** on the existing Naviq card).
3. Open a standard `https://` webpage (e.g., `https://www.wikipedia.org/`) and click the **Naviq** extension icon:
   - **Inspect Page:** Extracts page metadata, headings, links, buttons, inputs, forms, and text sections.
   - **Interactive Elements:** Classifies visible interactive elements with unique selectors and status.
   - **Target Resolver (Test):** Resolves structured target descriptions (`FOUND`, `AMBIGUOUS`, `NOT_FOUND`, `STALE_ELEMENT`, `INVALID_TARGET`).
   - **Action Executor (Test):** Tests page scrolling (`up`, `down`, `top`, `bottom`), `scrollIntoView`, `navigate`, `back`, `forward`, `reload`, and element-targeted `click`, `type`, `clear`, and `focus`.

## Current Capabilities

- Manifest V3 extension using minimal permissions (`activeTab`, `scripting`).
- Read-only DOM inspection and interactive element detection with zero password/value extraction.
- Target resolution engine with weighted scoring, contradiction checks, ambiguity detection, and `WeakRef` stale-element tracking.
- Controlled action execution (`click`, `type`, `clear`, `focus`, `scroll`, `scrollIntoView`) with safety blocks (`APPROVAL_REQUIRED` / `ACTION_BLOCKED`), post-action verification, max-1 stale-element/content-script recovery, per-tab concurrency locking, and standardized error classification.
- Safe browser navigation (`navigate`, `back`, `forward`, `reload`) with protocol validation, bounded timeouts, tab-closure detection, SPA/full navigation tracking, and automatic content-script reinjection.

## Extension ↔ Backend Integration

- **Centralized Backend URL (`extension/src/config/backendConfig.js`):** Defaults to `http://localhost:5000`; override at build time via `VITE_NAVIQ_BACKEND_URL`.
- **Extension Permissions:** Added `storage` (persists temporary development session IDs across MV3 service worker restarts) and explicit `host_permissions` (`http://localhost:5000/*`, `http://127.0.0.1:5000/*`).
- **CORS Setup:** Copy your extension ID from `chrome://extensions` and add `CLIENT_ORIGIN=chrome-extension://<your-extension-id>` to `backend/.env`.
- **Development Session Disclaimer:** Development sessions (`dev-<uuid>`) use `chrome.storage.local` and Socket.IO rooms for isolation testing only; they are **not** authenticated or production-secure.

## Permissions & `activeTab` Behavior

Naviq requests only the minimum Manifest V3 permissions required for user-initiated inspection and automation:
- `activeTab`
- `scripting`

No broad host permissions (`<all_urls>`) or `"tabs"` permission are requested. Because `activeTab` grants temporary access to the currently active tab when the user opens the popup, navigating to a **different origin** while the popup remains open may cause Chrome to restrict content-script reinjection until the user re-opens or re-invokes the extension on the new origin. In that situation, `navigationManager.js` reports `contentScriptReady: false` gracefully without crashing.

## Features Not Implemented Yet

- Gemini / LLM integration and natural-language-to-action planning.
- Autonomous multi-step agent loop and human-approval workflow UI.
- Backend API and MongoDB persistence.
- Custom PNG extension icons and Settings panel functionality.
