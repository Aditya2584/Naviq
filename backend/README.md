# Naviq Backend

Node.js + Express + MongoDB Atlas (Mongoose) + Socket.IO backend for **Naviq**.

## Security Architecture

- **Helmet:** Sets standard HTTP security headers and disables `x-powered-by`.
- **Input Validation (Zod):** Every route and Socket.IO event uses strict Zod schemas (`backend/src/utils/validationSchemas.js`, `backend/src/middleware/validateRequest.js`, `backend/src/sockets/socketEvents.js`) to reject unexpected fields, invalid types, and malformed IDs.
- **Payload Size Bounds:**
  - HTTP JSON / URL-encoded body limit: `100kb` (returns `413 PAYLOAD_TOO_LARGE` when exceeded).
  - Socket.IO transport buffer limit: `16 KB` (`maxHttpBufferSize`) and `4096` bytes per event payload (`PAYLOAD_TOO_LARGE`).
- **Error Handling & Logging:** Centralized `errorHandler` maps validation (`400`), malformed JSON (`400`), oversized payloads (`413`), CORS (`403`), rate limits (`429`), and internal errors (`500`) without leaking stack traces. `logger.js` redacts sensitive keys (`password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `mongodb_uri`).

## Rate-Limiting Configuration

- **HTTP API (`/api/*`):** `express-rate-limit` (`RATE_LIMIT_MAX_REQUESTS` per `RATE_LIMIT_WINDOW_MS`, default `100` requests / `60000ms`), returning `429 RATE_LIMIT_EXCEEDED`.
- **Socket.IO:**
  - Per-socket sliding-window event limit (`SOCKET_RATE_LIMIT_MAX_EVENTS` per `SOCKET_RATE_LIMIT_WINDOW_MS`, default `30` events / `10000ms`).
  - Per-IP concurrent connection limit (`SOCKET_MAX_CONNECTIONS_PER_IP`, default `20`).

## CORS Behavior

- **Production (`NODE_ENV=production`):** Strictly enforces the explicit `CLIENT_ORIGIN` allowlist. Wildcard `*` is rejected at startup.
- **Development (`NODE_ENV=development`):** When `CLIENT_ORIGIN` is empty, `localhost`, `127.0.0.1`, and valid 32-character unpacked `chrome-extension://` origins are permitted for local testing. When `CLIENT_ORIGIN` is set, only listed origins are allowed.
- CORS is **not** authentication.

## Socket.IO Validation Rules

- `client:ping`: Empty object or omitted.
- `client:join-session` / `client:leave-session`: Strict `{ sessionId }` where `sessionId` matches `^[a-zA-Z0-9_-]{4,64}$`.
- **Current Authentication Limitation:** User authentication is **not** implemented yet. A `sessionId` provides development-only room isolation and is **not** proof of user identity or ownership.

## Environment Variables

Configure locally in `backend/.env` (see `.env.example`):

- `PORT` (default `5000`)
- `NODE_ENV` (`development` | `test` | `production`)
- `CLIENT_ORIGIN` (comma-separated allowed origins)
- `MONGODB_URI` (required at server startup)
- `RATE_LIMIT_WINDOW_MS` (default `60000`)
- `RATE_LIMIT_MAX_REQUESTS` (default `100`)
- `SOCKET_RATE_LIMIT_WINDOW_MS` (default `10000`)
- `SOCKET_RATE_LIMIT_MAX_EVENTS` (default `30`)
- `SOCKET_MAX_CONNECTIONS_PER_IP` (default `20`)
- `GEMINI_API_KEY` (kept exclusively on the backend; never expose to the extension)
- `GEMINI_MODEL` (default `gemini-4-hydrogen`)
- `AI_REQUEST_TIMEOUT` (default `15000` ms)
- `ENABLE_AI_TEST_ENDPOINT` (default `false`; gates `POST /api/ai/test` in production)

## Gemini AI Integration

- **SDK & Model:** Uses Google's official `@google/genai` SDK (`GoogleGenAI`) with `gemini-4-hydrogen` by default.
- **Service Layer:** All Gemini calls are encapsulated in `backend/src/services/geminiService.js` (`generateText`, `generateStructuredJson`), keeping route handlers decoupled from provider SDK details.
- **Structured Output & Error Handling:** `generateStructuredJson` uses `responseMimeType: 'application/json'` and validates responses against strict Zod schemas. Errors are normalized into safe operational codes (`AI_NOT_CONFIGURED`, `AI_AUTH_ERROR`, `AI_RATE_LIMITED`, `AI_MODEL_UNAVAILABLE`, `AI_TIMEOUT`, `AI_EMPTY_RESPONSE`, `AI_INVALID_STRUCTURED_OUTPUT`, `AI_PROVIDER_ERROR`) without leaking API keys or stack traces.
- **Development Test Endpoint:** `POST /api/ai/test` accepts `{ "prompt": "..." }` (disabled in production unless `ENABLE_AI_TEST_ENDPOINT=true`).

## Prompt Engineering & Structured Output Framework

- **Prompt Management (`backend/src/prompts/`):**
  - `promptRegistry.js` registers versioned templates (`id@version`, e.g., `task-analysis@1.0.0`), validates dynamic template variables with Zod, and separates trusted `systemInstruction` from delimited untrusted user input (`<USER_TASK_DATA>...</USER_TASK_DATA>`).
- **5-Stage Structured Pipeline (`backend/src/services/structuredAiService.js`):**
  1. Prompt definition & variable validation (`buildPrompt`)
  2. Model generation (`geminiService` with `responseMimeType: 'application/json'`)
  3. Safe JSON parsing
  4. Strict Zod `.strict()` schema validation (rejects missing or unexpected fields such as actions, selectors, or scripts)
  5. Response normalization (`normalizeTaskSummary`)
- **Task Summary Test Endpoint (`POST /api/ai/analyze-test`):**
  - Request: `{ "task": "Find the cheapest flight from Bengaluru to Patna next Friday." }`
  - Response: `{ "success": true, "data": { "goal": "...", "entities": [...], "constraints": [...], "missingInformation": [...], "requiresClarification": false }, "meta": { "templateId": "task-analysis", "promptVersion": "1.0.0", "model": "gemini-4-hydrogen" } }`
  - Disabled in production unless `ENABLE_AI_TEST_ENDPOINT=true`.
- **Security Note:** Prompt instructions alone are **not** a security boundary. All untrusted user inputs and model outputs are validated deterministically by strict Zod schemas and backend route guards.

## Intent Understanding & Clarification Engine

- **Intent Service (`backend/src/services/intentService.js`):** Parses natural-language instructions using `intent-understanding@1.0.0` and `intent-clarification@1.0.0` templates into `intentRepresentationSchema`.
- **Supported Categories:** `SEARCH`, `NAVIGATE`, `EXTRACT_INFORMATION`, `COMPARE`, `FORM_FILLING`, `PURCHASE`, `BOOKING`, `COMMUNICATION`, `DATA_MANAGEMENT`, `OTHER`.
- **Clarification Engine (`backend/src/services/clarificationEngine.js`):** Deterministically evaluates `READY`, `NEEDS_CLARIFICATION`, `UNSUPPORTED`, and `INVALID`, generates non-redundant clarification questions, and safely merges multi-turn clarification updates without silently overwriting prior constraints.
- **Development Endpoints:**
  - `POST /api/ai/understand-test` (`{ "task": "..." }`)
  - `POST /api/ai/clarify-test` (`{ "intent": { ... }, "response": "..." }`)
  - Disabled in production unless `ENABLE_AI_TEST_ENDPOINT=true`.
- **Limitation:** Multi-turn clarification relies on explicit caller-provided `intent` state (no persistent conversation memory or database history in Phase 4.3).

## Browser Action Planning Engine

- **Planning Service (`backend/src/services/actionPlannerService.js`):** Converts a `READY` intent and optional Phase 2 `pageContext` into a validated `actionPlanSchema` using `action-planning@1.0.0`.
- **Supported Action Types:** `CLICK`, `TYPE`, `CLEAR`, `FOCUS`, `SCROLL`, `SCROLL_INTO_VIEW`, `NAVIGATE`, `BACK`, `FORWARD`, `RELOAD` (aligned 1:1 with Phase 2 extension executor).
- **Target Strategy:** Semantic target descriptions only (`accessibleName`, `text`, `placeholder`, `role`, `name`, `category`, `contextDescription`); CSS selectors, XPath, and executable code are rejected.
- **Plan Validation & Safety (`backend/src/services/planValidator.js`):** Enforces sequential `stepNumber`, non-duplicate/non-contradictory actions, valid HTTP(S) URLs, password blocking, deterministic `HIGH`/`CRITICAL` risk classification, and stops planning at the `APPROVAL_REQUIRED` boundary (`AWAITING_APPROVAL`).
- **Development Endpoint:** `POST /api/ai/plan-test` (`{ "intent": { ... }, "pageContext": null }`), disabled in production unless `ENABLE_AI_TEST_ENDPOINT=true`.

## Plan Safety, Risk Assessment & Integrity Engine

- **Independent Validator (`backend/src/services/planSafetyService.js`):** Every generated or submitted plan is checked for structural validity, Phase 2 executor compatibility, logical ordering, and safety before any future execution handoff.
- **Deterministic Risk Assessment (`backend/src/services/riskAssessmentService.js`):** Classifies actions as `LOW`, `MEDIUM`, `HIGH`, or `CRITICAL` based on action type, target context, reversibility, and external state impact. Always picks the stricter of model vs deterministic risk and flags discrepancies.
- **Approval Policy:** `HIGH` and `CRITICAL` actions require explicit user approval (`userApproved` is always `false` at planning/validation time). `APPROVED_FOR_REVIEW` means the plan passed structural/safety checks—**not** that the user approved execution.
- **Overall Safety Statuses:** `APPROVED_FOR_REVIEW`, `APPROVAL_REQUIRED`, `NEEDS_CLARIFICATION`, `BLOCKED`, `INVALID`.
- **Plan Integrity (`backend/src/utils/planIntegrity.js`):** Computes a canonical SHA-256 hash over plan goal, status, and ordered action definitions to detect post-validation mutations before future execution handoff (not authentication/authorization).
- **Development Endpoint:** `POST /api/ai/validate-plan-test` (`{ "plan": { ... }, "pageContext": null }`) runs deterministic validation without calling Gemini.

## Commands

```bash
npm install
npm run dev     # Development server (nodemon)
npm start       # Production startup
npm test        # Run automated unit & integration tests
```
