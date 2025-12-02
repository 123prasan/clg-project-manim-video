# Manim AI Video Generator

This project generates Manim videos from user prompts using Google Gemini, renders them inside a Docker image, and serves them via a WebSocket-driven UI.

## Quickstart

Requirements:
- Docker
- Node.js >= 18
- npm
- Redis (optional; falls back to in-memory rate-limiting if unavailable)

### 1. Set up environment

Copy your Gemini API key into a `.env` file at the project root:

```
GEMINI_API_KEY=your_api_key_here
JWT_SECRET=your_secret_key_here
REDIS_URL=redis://localhost:6379
```

The `JWT_SECRET` is optional; one will be generated at runtime if not provided. `REDIS_URL` is optional; if Redis is unavailable, the server falls back to in-memory rate-limiting.

### 2. Build Docker images

Build the Manim rendering image and the validator image:

```powershell
npm run build:images
```

Or separately:
```powershell
npm run build:manim
npm run build:validator
```

### 3. (Optional) Start Redis for distributed rate-limiting

If you have Docker and want persistent rate-limiting across server restarts:

```powershell
docker run -d -p 6379:6379 --name redis-cache redis:7-alpine
```

### 4. Install dependencies and start the server

```powershell
npm install
npm start
```

The server will run on http://localhost:5000.

## Architecture

- **Frontend** (`views/index.ejs`): Browser-based chat UI with real-time progress updates.
- **Backend** (`server.js`): Express + WebSocket server handling:
  - Token generation (`/auth/token` POST endpoint)
  - Chat history retrieval
  - Code generation via Gemini API
  - Containerized AST-based validation
  - Docker-based Manim rendering with resource limits
  - Per-IP rate-limiting (Redis-backed or in-memory)
- **Validator** (`validate_python.py` + `Dockerfile.validator`): Blocks dangerous imports/constructs (os, subprocess, eval, exec, etc.)
- **Database** (`db.js` + `manim_anon_chat.db`): SQLite chat history storage.

## Authentication & Rate-Limiting

- **JWT-based auth**: Clients must obtain a token from `/auth/token`, passed to WebSocket via query string.
- **Per-IP rate-limiting**: 1 generation per IP per minute. Backed by Redis if available, otherwise in-memory.

## Notes & Safety

- Generated code is executed inside a Docker container with resource limits (1GB memory, 1 CPU, no network access).
- An AST-based validator (`validate_python.py`) runs on generated scripts before rendering to block dangerous constructs.
- The server enforces per-IP rate-limiting to prevent abuse.
- Full error details are logged to `logs/errors.log` server-side; sanitized messages sent to clients.
- For production use, add:
  - Stricter sandboxing (non-root container user, seccomp profiles)
  - Authentication with user accounts and API keys
  - Centralized logging and monitoring
  - Auto-scaling and load balancing
  - HTTPS/TLS and CORS policies

## Useful npm scripts

- `npm run build:manim` — Build the Manim Docker image.
- `npm run build:validator` — Build the validator Docker image.
- `npm run build:images` — Build both images.
- `npm start` — Start the Node server.
- `npm run dev` — Start in development mode with `nodemon` (requires installation).
