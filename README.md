# DocMind AI

DocMind AI is a self-hostable, open-source document intelligence workspace built with Next.js App Router, TypeScript, Tailwind CSS, PostgreSQL (Drizzle ORM), Better Auth, client-side PDF.js extraction, and provider-neutral S3-compatible object storage.

By default, local development uses **PostgreSQL 16** for relational persistence and **RustFS** (`rustfs/rustfs:latest`) for lightweight, S3-compatible PDF binary storage—with zero cloud-provider lock-in.

---

## Architecture Overview

- **Frontend & API**: Next.js 16 App Router (`src/app`), TypeScript, Tailwind CSS
- **Authentication**: Better Auth (`better-auth`) with PostgreSQL session storage and email/password auth
- **Relational Database**: PostgreSQL 16 + Drizzle ORM (`src/lib/db`, `drizzle/`)
- **Object Storage**: Provider-neutral S3-compatible adapter (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) in `src/lib/storage/`
  - Local default: **RustFS** (`http://localhost:9000` API, `http://localhost:9001` Web Console)
  - Production/External: AWS S3, Cloudflare R2, Backblaze B2, or any S3-compatible service
- **PDF Ingestion**: Client-side PDF.js (`pdfjs-dist`) validation, page-ordered text extraction, normalization, and chunking (`src/lib/pdf/`)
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
| `GEMINI_API_KEY` | Optional | — | Reserved for optional future AI inference |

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
