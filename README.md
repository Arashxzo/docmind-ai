# DocMind AI

DocMind AI is a self-hostable, open-source document intelligence workspace built with Next.js App Router, TypeScript, Tailwind CSS, PostgreSQL (Drizzle ORM), Better Auth, client-side PDF.js extraction, and provider-neutral S3-compatible object storage.

By default, local development uses **PostgreSQL 16** for relational persistence and **RustFS** (`rustfs/rustfs:latest`) for lightweight, S3-compatible PDF binary storage—with zero cloud-provider lock-in.

---

## Architecture Overview

- **Frontend & API**: Next.js 16 App Router (`src/app`), TypeScript, Tailwind CSS
- **Authentication**: Better Auth (`better-auth`) with PostgreSQL session storage and email/password auth
- **Relational Database & Vector Store**: PostgreSQL 16 with `pgvector` (`pgvector/pgvector:pg16`) + Drizzle ORM (`src/lib/db`, `drizzle/`)
- **Object Storage**: Provider-neutral S3-compatible adapter (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) in `src/lib/storage/`
  - Local default: **RustFS** (`http://localhost:9000` API, `http://localhost:9001` Web Console)
  - Production/External: AWS S3, Cloudflare R2, Backblaze B2, or any S3-compatible service
- **PDF Ingestion**: Client-side PDF.js (`pdfjs-dist`) validation, page-ordered text extraction, normalization, and chunking (`src/lib/pdf/`)
- **Cloud Embeddings & Semantic Retrieval**: Provider-agnostic online cloud embedding layer (`src/lib/embeddings/`) + `pgvector` cosine similarity search (`src/lib/rag/search.ts`) following a **Bring Your Own API Key (BYO API Key)** model
- **Production RAG Chat & Citations**: Provider-agnostic online cloud LLM completion & SSE streaming (`src/lib/chat/`, `/api/chat`) with clickable page-level citations and strict separation from embedding models
- **Local Fallback Mode**: Automatically falls back to browser IndexedDB when backend environment variables are not configured

---

## Prerequisites

- **Node.js** 20+ and **npm** (or **Bun**)
- **Docker** and **Docker Compose v2** (`docker compose`) for running local PostgreSQL and RustFS containers
- **OpenSSL** (optional, for generating `BETTER_AUTH_SECRET`)

---

## Local Development Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env.local` (never commit `.env.local` or `.env`):

```bash
cp .env.example .env.local
```

Generate a secure `BETTER_AUTH_SECRET` (at least 32 characters) and add it to `.env.local`:

```bash
openssl rand -base64 32
```

> **Note:** The default `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` in `.env.example` match the local defaults in `docker-compose.yml` for convenience. Change them before exposing any environment beyond `localhost`.

### 3. Start PostgreSQL and RustFS

Start the 2 lightweight local infrastructure containers (`docmind-postgres` and `docmind-rustfs`):

```bash
docker compose up -d
```

Verify both containers report healthy status:

```bash
docker compose ps
```

### 4. Apply Database Migrations and Initialize the Private Bucket

Run Drizzle database migrations and initialize the private `docmind-pdfs` bucket in RustFS via standard S3 API calls (`HeadBucket` / `CreateBucket`):

```bash
npm run db:migrate
npm run storage:init
```

> Bucket initialization is idempotent. Even if you skip `npm run storage:init`, the storage adapter automatically ensures the private bucket exists on the first PDF upload.

### 5. Start the Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## Stopping & Managing Local Containers

- **Stop containers (preserves data volumes):**
  ```bash
  docker compose down
  ```
- **View container logs:**
  ```bash
  docker compose logs -f rustfs
  docker compose logs -f postgres
  ```
- **Reset all local database and PDF storage data (destructive):**
  ```bash
  docker compose down -v
  ```

---

## Accessing the RustFS Web Console

RustFS includes a built-in Web Console on port `9001`:

- **Console URL**: [http://localhost:9001](http://localhost:9001)
- **S3 API Endpoint**: `http://localhost:9000`
- **Username (`Access Key`)**: value of `S3_ACCESS_KEY_ID` (default: `docmind_rustfs`)
- **Password (`Secret Key`)**: value of `S3_SECRET_ACCESS_KEY` (default: `docmind_rustfs_dev_secret`)

All uploaded PDFs are stored inside the private `docmind-pdfs` bucket under user- and workspace-scoped keys:

```text
users/{userId}/workspaces/{workspaceId}/documents/{documentId}/{fileName}.pdf
```

The bucket remains **private** by default. Authenticated users only access PDFs through `/api/documents/[id]/file`, which enforces database ownership checks before streaming the file or issuing short-lived SigV4 presigned URLs.

---

## Environment Variables Reference

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Backend mode | `postgresql://docmind:docmind_dev_password@localhost:5432/docmind` | PostgreSQL connection string |
| `BETTER_AUTH_URL` | Backend mode | `http://localhost:3000` | Base URL for auth callbacks |
| `BETTER_AUTH_SECRET` | Backend mode | *(32+ random chars)* | Session signing & token encryption secret |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Optional | `http://localhost:3000` | Comma-separated extra allowed origins |
| `S3_ENDPOINT` | Custom S3 only | `http://localhost:9000` | Custom S3 API endpoint (omit for AWS S3) |
| `S3_REGION` | Backend mode | `us-east-1` | S3 region (or `auto` for Cloudflare R2) |
| `S3_BUCKET` | Backend mode | `docmind-pdfs` | Private bucket name for PDF binaries |
| `S3_ACCESS_KEY_ID` | Backend mode | `docmind_rustfs` | S3 access key ID |
| `S3_SECRET_ACCESS_KEY` | Backend mode | `docmind_rustfs_dev_secret` | S3 secret access key |
| `S3_FORCE_PATH_STYLE` | Optional | `true` when `S3_ENDPOINT` is set | Path-style vs virtual-hosted-style addressing |
| `APP_URL` | Optional | `http://localhost:3000` | Public application URL |
| `CREDENTIAL_ENCRYPTION_KEY` | Recommended | *(32+ random chars)* | AES-256-GCM key for encrypting stored user embedding credentials (derives via HKDF from `BETTER_AUTH_SECRET` if omitted) |
| `EMBEDDING_ALLOW_PERSONAL_PROVIDERS` | Optional | `true` | Allow users to configure personal online embedding API keys in `/settings` |
| `EMBEDDING_PROVIDER` | Optional | `openai-compatible` or `http` | Global admin cloud embedding adapter ID |
| `EMBEDDING_BASE_URL` | Optional | `https://api.openai.com/v1` | Global HTTPS cloud embedding API base URL |
| `EMBEDDING_ENDPOINT_PATH` | Optional | `/embeddings` | Endpoint path appended to `EMBEDDING_BASE_URL` |
| `EMBEDDING_API_KEY` | Optional | — | Global cloud embedding provider API key (BYO key) |
| `EMBEDDING_MODEL` | Optional | `text-embedding-3-small` | Global embedding model identifier |
| `EMBEDDING_DIMENSIONS` | Optional | `1536` | Exact expected vector dimensionality (1–16384) |
| `EMBEDDING_TIMEOUT` | Optional | `30000` | Request timeout in milliseconds |
| `EMBEDDING_BATCH_SIZE` | Optional | `32` | Chunks per embedding batch request |
| `EMBEDDING_NORMALIZATION` | Optional | `none` | Vector normalization strategy (`none` or `l2`) |
| `EMBEDDING_VERSION` | Optional | `v1` | Optional collection version tag for forced re-indexing |
| `EMBEDDING_CUSTOM_HEADERS` | Optional | — | JSON object of extra HTTP headers for global provider |
| `EMBEDDING_PROVIDER_OPTIONS` | Optional | — | JSON object of adapter-specific options (e.g. `requestFormat`, `authScheme`) |
| `CHAT_ALLOW_PERSONAL_PROVIDERS` | Optional | `true` | Allow users to configure personal online chat LLM API keys in `/settings` |
| `CHAT_PROVIDER` | Optional | `openai-compatible` or `http` | Global admin cloud chat LLM adapter ID |
| `CHAT_BASE_URL` | Optional | `https://openrouter.ai/api/v1` | Global HTTPS cloud chat completion API base URL |
| `CHAT_ENDPOINT_PATH` | Optional | `/chat/completions` | Endpoint path appended to `CHAT_BASE_URL` |
| `CHAT_API_KEY` | Optional | — | Global cloud chat LLM API key (BYO key) |
| `CHAT_MODEL` | Optional | `openai/gpt-4o-mini` | Generative chat model ID (must NOT be an embedding model) |
| `CHAT_TIMEOUT` | Optional | `60000` | Chat request timeout in milliseconds |
| `CHAT_MAX_OUTPUT_TOKENS` | Optional | `1200` | Maximum assistant output tokens per turn |
| `CHAT_TEMPERATURE` | Optional | `0.2` | Sampling temperature (`0`–`2`) |
| `CHAT_CUSTOM_HEADERS` | Optional | — | JSON object of extra HTTP headers for global chat provider |
| `CHAT_PROVIDER_OPTIONS` | Optional | — | JSON object of adapter-specific chat options (e.g. `extraBody`, `responseTextPath`) |
| `OCR_ALLOW_PERSONAL_PROVIDERS` | Optional | `true` | Allow users to configure personal online OCR API keys in `/settings#ocr-providers` |
| `OCR_PROVIDER` | Optional | `http` or `openai-compatible` | Global admin online OCR adapter ID |
| `OCR_BASE_URL` | Optional | `https://api.mistral.ai/v1` | Global HTTPS cloud OCR endpoint base URL |
| `OCR_ENDPOINT_PATH` | Optional | `/ocr` | Endpoint path appended to `OCR_BASE_URL` |
| `OCR_API_KEY` | Optional | — | Global online OCR provider API key (BYO key) |
| `OCR_MODEL` | Optional | `mistral-ocr-latest` | OCR or vision model identifier |
| `OCR_TIMEOUT` | Optional | `45000` | Per-page OCR timeout in milliseconds (`1000`–`180000`) |
| `OCR_MAX_RETRIES` | Optional | `2` | Retry count for transient HTTP `429`/`5xx`/network failures (`0`–`5`) |
| `OCR_MAX_PAGES` | Optional | `100` | Maximum allowed pages per document (`1`–`500`) |
| `OCR_MAX_FILE_SIZE_BYTES` | Optional | `26214400` | Maximum upload size in bytes (`25 MB` default) |
| `OCR_MIN_NATIVE_PAGE_CHARS` | Optional | `25` | Minimum meaningful characters before treating a PDF page as needing OCR |
| `RATE_LIMIT_ENABLED` | Optional | `true` | Enable PostgreSQL-backed API rate limiting across routes |
| `RATE_LIMIT_WINDOW_MS` | Optional | `60000` | Fixed/sliding window duration in milliseconds (`1000`–`3600000`) |
| `RATE_LIMIT_AUTH_PER_WINDOW` | Optional | `20` | Auth mutation attempts per IP/window on `/api/auth/*` |
| `RATE_LIMIT_CHAT_PER_WINDOW` | Optional | `25` | Chat completion requests per user/window on `/api/chat` |
| `RATE_LIMIT_UPLOAD_PER_WINDOW` | Optional | `20` | Document uploads & presigns per user/window |
| `RATE_LIMIT_INGESTION_PER_WINDOW` | Optional | `30` | Ingestion submissions per user/window |
| `RATE_LIMIT_EMBEDDING_PER_WINDOW` | Optional | `25` | Embedding triggers & bulk re-embed calls per user/window |
| `RATE_LIMIT_OCR_PER_WINDOW` | Optional | `20` | OCR job & page requests per user/window |
| `RATE_LIMIT_PROVIDER_TEST_PER_WINDOW` | Optional | `15` | Provider connectivity diagnostics per user/window |
| `RATE_LIMIT_SEARCH_PER_WINDOW` | Optional | `60` | Semantic search queries per user/window |

---

## Configuring External S3-Compatible Providers

DocMind AI uses standard AWS SDK v3 (`@aws-sdk/client-s3`) and AWS SigV4 signing with zero provider-specific branches in application code. You can switch storage providers solely through environment variables:

### AWS S3

```dotenv
# Omit S3_ENDPOINT so AWS SDK routes to standard regional S3 endpoints
S3_REGION="us-east-1"
S3_BUCKET="your-private-docmind-bucket"
S3_ACCESS_KEY_ID="AKIA..."
S3_SECRET_ACCESS_KEY="..."
S3_FORCE_PATH_STYLE="false"
```

### Cloudflare R2

```dotenv
S3_ENDPOINT="https://<ACCOUNT_ID>.r2.cloudflarestorage.com"
S3_REGION="auto"
S3_BUCKET="docmind-pdfs"
S3_ACCESS_KEY_ID="<R2_ACCESS_KEY_ID>"
S3_SECRET_ACCESS_KEY="<R2_SECRET_ACCESS_KEY>"
S3_FORCE_PATH_STYLE="true"
```

### Backblaze B2 (S3-Compatible API)

```dotenv
S3_ENDPOINT="https://s3.us-west-004.backblazeb2.com"
S3_REGION="us-west-004"
S3_BUCKET="docmind-pdfs"
S3_ACCESS_KEY_ID="<B2_KEY_ID>"
S3_SECRET_ACCESS_KEY="<B2_APPLICATION_KEY>"
S3_FORCE_PATH_STYLE="true"
```

After updating `.env.local`, run `npm run storage:init` to verify credentials and ensure the private bucket exists.

---

## Data Persistence & Backup Considerations

1. **Docker Named Volumes**:
   - `docmind_postgres_data` stores PostgreSQL tables (users, sessions, documents, extracted pages, chunks, conversations).
   - `docmind_rustfs_data` stores raw PDF binaries inside RustFS (`/data`).
   - Named volumes avoid cross-platform host permission mismatches—note that the official `rustfs/rustfs:latest` image runs as non-root UID/GID `10001:10001`. If you ever switch from a named volume to a host bind mount (e.g., `./data/rustfs:/data`), ensure the host directory is owned by `10001:10001` (`chown -R 10001:10001 ./data/rustfs`).
2. **Backups**:
   - **PostgreSQL**: Periodically export with `docker exec docmind-postgres pg_dump -U docmind docmind > backup.sql`.
   - **Object Storage**: Sync or replicate the `docmind-pdfs` bucket using any S3-compatible CLI/backup tool (or snapshot the `docmind_rustfs_data` Docker volume while the container is stopped).
3. **Referential Integrity**:
   - Keep PostgreSQL and S3 backups aligned: `documents.storage_key` in PostgreSQL references the exact object key in your S3 bucket.

---

## Testing & Verification Scripts

```bash
# TypeScript typecheck
npm run lint

# Run unit tests (storage adapter, env config, security, PDF validation/chunking)
npx tsx --test "src/**/*.test.ts"

# Production Next.js build
npm run build
```

To run the optional live RustFS integration test against a running RustFS container (`http://localhost:9000`):

```bash
RUSTFS_INTEGRATION_TEST=1 npx tsx --test src/lib/storage/s3Adapter.test.ts
```

---

## Phase 6 — Provider-Agnostic Cloud Embeddings, `pgvector` & Semantic RAG

### Online-Only & Bring Your Own API Key (BYO API Key) Policy

DocMind AI is strictly self-hostable and **does not bundle, host, or pay for any AI models**.
- Users and self-hosters supply their own **online, cloud-hosted** embedding API credentials and pay their own provider billing directly.
- Local inference runtimes (such as Ollama, llama.cpp, or local loopback URLs) and private/link-local addresses (`localhost`, `127.0.0.1`, RFC1918, `169.254.x.x`) are intentionally blocked at validation time.
- If no embedding provider is configured, PDF upload, extraction, reading, and conversation history continue working normally without interruption.

### Global Administrator vs. Personal User Configuration

DocMind AI resolves embedding credentials with strict precedence:
1. **Personal User Configuration** (in `/settings` -> *Online Cloud Embedding Provider*, stored encrypted per user when `EMBEDDING_ALLOW_PERSONAL_PROVIDERS=true` and enabled).
2. **Global Administrator Configuration** (configured via `EMBEDDING_*` variables in `.env.local`).
3. **Not Configured** (`EMBEDDING_NOT_CONFIGURED`, surfaced cleanly in `/settings` diagnostics and `/documents` search without breaking ingestion).

### Supported Online Provider Configurations

#### OpenAI-Compatible Endpoints (OpenAI, OpenRouter, Together, Fireworks, DeepInfra, Voyage)

- Adapter ID: `openai-compatible`
- Base URL: `https://api.openai.com/v1` (or your cloud provider's OpenAI-compatible base URL)
- Endpoint Path: `/embeddings`
- Model / Dimensions: e.g., `text-embedding-3-small` (`1536`) or `text-embedding-3-large` (`3072`)

#### Generic Cloud HTTP Adapter (`http`) — Gemini REST & Cohere v2 Examples

- **Gemini REST (`batchEmbedContents`)**:
  - Adapter ID: `http`
  - Base URL: `https://generativelanguage.googleapis.com/v1beta`
  - Endpoint Path: `/models/gemini-embedding-001:batchEmbedContents`
  - Model: `models/gemini-embedding-001`, Dimensions: `768`, Normalization: `l2`
  - Provider Options JSON:
    ```json
    {
      "requestFormat": "gemini_batch",
      "authHeaderName": "x-goog-api-key",
      "authScheme": "raw"
    }
    ```
- **Cohere v2 (`/embed`)**:
  - Adapter ID: `http`
  - Base URL: `https://api.cohere.com/v2`
  - Endpoint Path: `/embed`
  - Model: `embed-english-v3.0`, Dimensions: `1024`
  - Provider Options JSON:
    ```json
    {
      "requestFormat": "cohere",
      "inputType": "search_document"
    }
    ```

#### Extending with Custom Online Adapters

Implement `EmbeddingProviderAdapter` from `src/lib/embeddings/types.ts` and register it via `registerEmbeddingProviderAdapter(adapter)` in `src/lib/embeddings/registry.ts`—no changes to the embedding pipeline or semantic search engine are required.

### Credential Encryption Security

- Personal API keys and custom HTTP headers are encrypted server-side using **AES-256-GCM** (`src/lib/security/encryption.ts`) before saving to PostgreSQL `embedding_providers`.
- Set a dedicated `CREDENTIAL_ENCRYPTION_KEY` (32+ chars) in `.env.local`. If omitted, DocMind derives an isolated HKDF-SHA256 subkey from `BETTER_AUTH_SECRET`.
- Raw API keys and secret headers are **never** returned to the browser, stored in `localStorage`/IndexedDB, or written to logs/errors (masked previews like `••••1234` only).

### Upgrading PostgreSQL to `pgvector/pgvector:pg16` Safely

`docker-compose.yml` uses `pgvector/pgvector:pg16` (PostgreSQL 16 data format compatible with existing `postgres:16-alpine` volumes):

```bash
# 1. Recreate only the postgres service while preserving docmind_postgres_data
docker compose up -d --no-deps postgres

# 2. Apply Drizzle migration 0001_phase6_embeddings_pgvector.sql (enables vector extension + HNSW indexes)
npm run db:migrate
```

**Multi-Dimension Vector Storage & Model Changes**:
- Vectors are stored in `document_chunk_embeddings` keyed by `(chunk_id, config_fingerprint)` with partial expression HNSW indexes for `384`, `512`, `768`, `1024`, `1536` (`vector(N)`) and `3072` (`halfvec(3072)`).
- Rotating your API key preserves `configFingerprint` and keeps existing embeddings intact.
- Changing model or dimensions computes a new `configFingerprint`, preserves historical embeddings in their collection, and lets you re-embed ready documents in `/settings` or `/documents`.

### Embedding Pipeline & Semantic Retrieval Troubleshooting

- **`EMBEDDING_NOT_CONFIGURED` during search**: Configure a personal provider in `/settings` or `EMBEDDING_*` variables in `.env.local`, then click **Index** on ready documents or **Re-embed Ready Documents** in `/settings`.
- **`INVALID_CREDENTIALS` / `RATE_LIMITED` / `DIMENSION_MISMATCH`**: Use **Test Connection** in `/settings` to inspect latency, HTTP error mapping, and exact returned dimensionality before re-indexing.
- **Partial indexing or interrupted jobs**: Click **Index** / **Retry Index** on a document—chunks already marked `ready` with matching SHA-256 `content_hash` are skipped automatically so only remaining chunks are sent to your provider.

---

## Phase 7 — Production AI Chat, RAG Retrieval & Page-Level Citations

### Separate Embedding vs. Generative Chat LLM Providers

DocMind AI keeps **embedding models** and **generative chat completion models** strictly separate:
- **Embeddings** (`EMBEDDING_*` or `/settings#embedding-providers`) vectorize PDF chunks and search queries into PostgreSQL `pgvector` (e.g. `nvidia/nemotron-3.5-embed-1b:free` at `2048` dimensions).
- **Chat LLM** (`CHAT_*` or `/settings#chat-providers`) synthesizes grounded answers from retrieved `<document_context>` passages (e.g. `openai/gpt-4o-mini`, `anthropic/claude-3.5-sonnet`, or `gpt-4o-mini`).
- Passing an embedding model identifier into chat settings is rejected automatically at validation time.

Like embeddings, chat providers are **online-only and BYO API Key**: local inference endpoints (Ollama, `localhost`, loopback/RFC1918/metadata IPs) and unencrypted `http://` URLs are rejected.

### Database Migration (`0002_phase7_chat_providers.sql`)

If upgrading an existing Phase 6 database, apply the new chat provider migration:

```bash
npm run db:migrate
```

This adds the `chat_providers` table with AES-256-GCM encrypted API keys/custom headers (`encrypted_api_key`, `encrypted_custom_headers`), generation defaults (`max_output_tokens`, `temperature`, `timeout_ms`), and diagnostic status columns.

### Supported Cloud Chat Provider Examples

1. **OpenRouter**:
   - Adapter ID: `openai-compatible`
   - Base URL: `https://openrouter.ai/api/v1`
   - Endpoint Path: `/chat/completions`
   - Model: `openai/gpt-4o-mini` (or any chat model available on your OpenRouter account)
2. **OpenAI**:
   - Adapter ID: `openai-compatible`
   - Base URL: `https://api.openai.com/v1`
   - Endpoint Path: `/chat/completions`
   - Model: `gpt-4o-mini`
3. **Generic Cloud HTTP Endpoint (`http`)**:
   - Supports custom auth headers (`authHeaderName`, `authScheme`), merged `extraBody` fields, and `responseTextPath` dot-path text extraction via `providerOptions`.

### End-to-End RAG Pipeline & Streaming Flow

1. **Ownership & Indexing Gate**: `POST /api/chat` verifies Better Auth session ownership on both the conversation and all selected `documentIds`, resolves effective chat and embedding configurations (`Personal > Global`), and verifies the selected PDFs have vector embeddings under the active embedding collection (`DOCUMENT_NOT_INDEXED` otherwise).
2. **Semantic Retrieval (`pgvector`)**: Embeds the user question and retrieves the top `settings.ai.maxContextChunks` passages scoped strictly to the selected ready PDFs (`src/lib/rag/search.ts`).
3. **Prompt Injection Defense & Grounding**: Untrusted PDF text is sanitized (`sanitizeUntrustedDocumentText`) and wrapped inside `<document_context>` blocks with strict citation instructions (`strict` vs `balanced` citation policy).
4. **SSE Streaming & Atomic Persistence**: Streams incremental token deltas over Server-Sent Events (`meta` -> `delta` -> `done`), supports client-side abort (`Stop` button -> `AbortController` -> `STREAM_INTERRUPTED`), and atomically persists completed user/assistant turns and `SourceCitation[]` page links to PostgreSQL (`conversations` + `chat_messages`). Aborted or errored streams are never persisted as false completed answers.
5. **Interactive Citations & Safe Markdown**: Assistant replies render via an XSS-safe pure-React Markdown renderer (`src/components/chat/MarkdownRenderer.tsx`) with clickable `[1]` badges and source cards that jump directly to `/documents/[id]?page=N` or scroll/switch pages inline in split PDF view.

---

## Phase 8 — Production OCR, Scanned PDF Processing & Image Text Extraction

### Native-First Document Handling & Supported Formats

DocMind AI supports **PDFs (`.pdf`)**, **PNG images (`.png`)**, and **JPEG images (`.jpg`, `.jpeg`)** with strict magic-byte validation (`%PDF-`, PNG signature, JPEG SOI header):
- **Native Text PDFs**: Extracted directly on the client via PDF.js without invoking OCR (`ocrStatus: 'not_required'`).
- **Scanned PDFs**: Pages below `OCR_MIN_NATIVE_PAGE_CHARS` (`25` meaningful Unicode characters by default) are flagged `ocr_required`, stored privately in RustFS/S3, and withheld from RAG embeddings until OCR finishes.
- **Mixed PDFs (Native + Scanned Pages)**: Native pages keep their PDF.js text untouched (`extractionSource: 'native'`); only scanned pages are rendered sequentially (one canvas at a time, immediately disposed) or processed via direct-PDF OCR and merged back in exact page order.
- **Direct Images (`PNG` / `JPEG`)**: Uploaded directly to private S3 storage, processed via your configured online OCR provider, and viewable side-by-side (`Original Image` vs `OCR Text`) with Page `1` citations.

### Online-Only & Bring Your Own OCR Provider Policy

Like embeddings and chat LLMs, OCR providers in DocMind AI are **strictly independent**, **online-only**, and **Bring Your Own API Key**:
- Configured in `/settings#ocr-providers` (`ocr_providers` table with AES-256-GCM encrypted API keys & headers) or globally via `OCR_*` variables in `.env.local` (`Personal > Global`).
- Local inference binaries and loopback/private targets (`localhost`, `127.0.0.1`, RFC1918, `169.254.x.x`, `tesseract-local`, `paddleocr-local`, `ollama`) and insecure `http://` endpoints are blocked.
- Supports **Mistral OCR** (`http` + `requestFormat: "mistral_ocr"`, direct multi-page PDF + image support), **OCR.space** (`http` + `requestFormat: "ocrspace_multipart"`), **OpenAI / OpenRouter Vision OCR** (`openai-compatible`), and **Custom HTTPS OCR Endpoints** (`http` multipart/JSON with configurable auth headers & `responseTextPath`).

### Database Migration (`0003_phase8_ocr.sql`)

Apply the Phase 8 migration before starting the app against PostgreSQL:

```bash
npm run db:migrate
```

This adds:
- `ocr_providers` (per-user encrypted BYO OCR provider credentials and connectivity diagnostics)
- `document_ocr_jobs` (resumable job tracking, per-page targets, and cancellation support)
- OCR metadata columns on `documents` and per-page `extraction_source` / `ocr_status` / `ocr_error` columns on `document_pages`.

### Resumable Execution, Security & Citation Traceability

- **Resumable Execution & Checkpoints**: Each page result persists immediately in PostgreSQL (`savePageOcrResult`). Failed or interrupted runs mark the document `ocr_failed` and allow retrying only failed/pending pages (`retryFailedOnly: true`) without re-processing completed or native pages.
- **Prompt-Injection Defense**: OCR-extracted text passes through normalization and `sanitizeUntrustedDocumentText` before chunking, embedding, and prompt assembly.
- **OCR Source Attribution**: Semantic retrieval (`src/lib/rag/search.ts`) joins `document_pages.extraction_source` so citations from OCR'd pages and images preserve exact page numbers and surface `[OCR]` tags in chat and the reader.

---

## Phase 9 — Security Hardening, Reliability & Performance

### Core Hardening Controls

- **CSRF & Origin Enforcement**: State-changing endpoints (`/api/*`, including `/api/auth/[...all]` `POST`) enforce `assertSameOriginMutation`, checking `Sec-Fetch-Site`, `Origin`, `Referer`, and rejecting cookie-authenticated mutations missing origin context with `403 FORBIDDEN_ORIGIN`.
- **PostgreSQL-Backed Distributed Rate Limiting (`0004_phase9_security_rate_limits.sql`)**: Replaces per-process counters with atomic PostgreSQL bucket upserts in `rate_limits` (with graceful in-memory fallback when running offline/IndexedDB mode) and standard `429` + `Retry-After` / `X-RateLimit-*` headers.
- **SSRF & DNS Rebinding Defense (`src/lib/security/ssrf.ts`)**: All BYO cloud provider HTTP clients (embedding, chat, OCR) enforce HTTPS, block IPv4 loopback/private/link-local/CGNAT/metadata ranges and full/hex-encoded IPv6 private/mapped ranges (`[::1]`, `fc00::/7`, `fe80::/10`, `[::ffff:7f00:1]`), validate runtime DNS resolution before issuing requests, disable automatic redirects, and cap buffered upstream payloads (`readBoundedResponseText`).
- **AES-256-GCM Credential & Log Hardening**: `src/lib/security/encryption.ts` validates strict 12-byte IV and 16-byte authentication tag lengths on decryption, and `src/lib/security/logger.ts` strips/redacts sensitive credentials and signed URL query tokens before error or event logging.
- **Payload Bounds, Prototype Safety & File Isolation**: API routes bound JSON body sizes (`readBoundedJsonBody` -> `413 PayloadTooLargeError`), validate entity IDs (`assertSafeEntityId`), sanitize adapter `extraBody`/`extraFields` and custom headers (`sanitizePlainJsonRecord`, `filterSafeCustomHeaders`), reject protocol-relative `//` Markdown links, and serve stored documents with `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`.
- **Database Query & Job Reliability Optimization**: `0004_phase9_security_rate_limits.sql` adds `documents_owner_size_idx` for indexed SQL duplicate detection; embedding status aggregation uses SQL `GROUP BY` instead of loading raw rows into memory; conversation cleanup on delete uses SQL JSONB containment (`@>`); and OCR/embedding runners recover stale jobs (`> 15m`) and acquire atomic in-memory locks before async DB work.

### Applying Phase 9 Migration

```bash
npm run db:migrate
```

