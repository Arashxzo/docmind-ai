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

