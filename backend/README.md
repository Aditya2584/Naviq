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

## Commands

```bash
npm install
npm run dev     # Development server (nodemon)
npm start       # Production startup
npm test        # Run automated unit & integration tests
```
