# DocMind AI

DocMind AI is a self-hostable document workspace for managing PDFs and images, extracting their text, finding relevant passages, and chatting with documents using page-level citations. It combines a Next.js App Router application with Better Auth, PostgreSQL/Drizzle, `pgvector`, PDF.js, and private S3-compatible object storage.

DocMind is designed for individuals and teams who want to run the application and control their data. Embeddings, chat, and OCR are separate optional cloud-provider integrations: configure each one independently, or let each user bring personal provider credentials. DocMind does not require a paid AI service, include local inference, or depend on Supabase or project-owner-hosted infrastructure.

> **License:** Apache-2.0. See [LICENSE](LICENSE).

## Features

- Upload, organize, and view PDF, PNG, and JPEG documents.
- Extract native PDF text in the browser with PDF.js; use an optional cloud OCR provider for scanned pages and images.
- Search indexed document passages semantically with PostgreSQL `pgvector`.
- Chat with selected documents using a separate optional cloud LLM and page-level source citations.
- Configure embedding, chat, and OCR providers independently, with global defaults or personal credentials.
- Authenticate with email and password; keep document and workspace data scoped to the signed-in user.
- Store original files in a private S3-compatible bucket (RustFS is included for self-hosting).
- Fall back to browser IndexedDB/local storage when the backend is not configured. This is a separate local mode; its data is not synchronized to the server.

## Architecture and data flow

```mermaid
flowchart LR
  User[Browser user] --> UI[Next.js App Router UI]
  UI -->|sign in / API requests| App[Next.js server and API routes]
  UI -->|native PDF text extraction| PDF[PDF.js in browser]
  UI -->|local fallback when backend is unconfigured| IDB[IndexedDB and local storage]
  App --> Auth[Better Auth]
  Auth --> DB[(PostgreSQL 16 + Drizzle)]
  App --> DB
  App --> S3[(Private RustFS / S3-compatible storage)]
  App -->|document chunks and search queries| Embed[Configured cloud embedding API]
  Embed -->|vectors| DB
  App -->|retrieved passages and question| Chat[Configured cloud chat API]
  Chat -->|answer and citations| UI
  PDF -->|extracted pages and chunks| App
  App -->|scanned pages / images when OCR is requested| OCR[Configured cloud OCR API]
  OCR -->|recognized text| App
```

In the authenticated backend mode, the browser extracts native PDF text and sends document content and metadata to the application. The server validates uploads, stores original files in private object storage, and stores document records, extracted pages, chunks, embeddings, and conversations in PostgreSQL. Embedding requests, OCR requests, and chat completions go to the corresponding configured provider; the three capabilities can use different providers and credentials. Chat retrieval uses `pgvector` and returns citations linked to document pages.

## Screenshots

Desktop-width captures from the local authenticated workspace. The demo account currently has no uploaded documents or conversations; select an image to open it at full size.

<table>
  <tr>
    <th>Overview</th>
    <th>Documents and semantic search</th>
  </tr>
  <tr>
    <td><a href="public/screenshots/overview.png"><img src="public/screenshots/overview.png" alt="DocMind AI overview dashboard" width="480"></a></td>
    <td><a href="public/screenshots/documents.png"><img src="public/screenshots/documents.png" alt="Document library and semantic search" width="480"></a></td>
  </tr>
  <tr>
    <th>Research conversations</th>
    <th>Account and workspace settings</th>
  </tr>
  <tr>
    <td><a href="public/screenshots/conversations.png"><img src="public/screenshots/conversations.png" alt="Research conversations" width="480"></a></td>
    <td><a href="public/screenshots/settings.png"><img src="public/screenshots/settings.png" alt="Account and workspace settings" width="480"></a></td>
  </tr>
</table>

## Requirements

### Self-hosted Docker deployment

- A host supported by Docker Engine and Docker Compose v2.
- Network access to pull the application dependencies/images and, when used, reach configured cloud AI APIs.
- Persistent disk space for the PostgreSQL database and uploaded document objects. Capacity depends on usage.
- A reverse proxy with HTTPS is recommended for public access. The Compose app port is bound to the host loopback interface by default; PostgreSQL and RustFS are not published to the host.

The included Compose setup uses digest-pinned PostgreSQL 16/`pgvector` and RustFS images. AI provider credentials are not required to start the application; semantic indexing, chat, and OCR require their respective provider configuration.

### Local development

- Node.js 22 (Node.js 20.19 or newer) and npm.
- Docker Engine and Docker Compose v2 for local PostgreSQL/RustFS.

## Quick start: self-host with Docker

1. Clone the repository and prepare a private environment file:

   ```sh
   git clone https://github.com/Arashxzo/docmind-ai.git
   cd docmind-ai
   cp .env.example .env
   ```

   On PowerShell, use `Copy-Item .env.example .env`.

2. Replace every `CHANGE_ME` value in `.env` with a unique random value. In particular, set `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`. For example, generate a URL-safe random string with `openssl rand -hex 32`. Set `APP_URL` and `BETTER_AUTH_URL` to the same canonical application origin (use your HTTPS URL behind a reverse proxy in production). Keep `.env` private and backed up.

3. Build and start the production application and its dependencies:

   ```sh
   docker compose up -d --build
   docker compose ps
   ```

   The production container validates required settings, waits for PostgreSQL and RustFS, applies pending Drizzle migrations, and then starts Next.js with its production server. The private document bucket is created automatically when first needed. No separate database initialization command is required.

4. Put an HTTPS reverse proxy in front of `http://127.0.0.1:3000`, then open your configured `APP_URL` and create an account. There is no initial administrator account; email/password registration is enabled.

For upgrades, backups, and the complete environment variable reference, see [Deployment and backup](docs/backup-restore.md) and [Environment variables](docs/environment.md).

## Local development (separate from production)

1. Copy `.env.example` to both `.env` (for Compose interpolation) and `.env.local` (for the local Next.js process). Set unique secrets in both files; set `DATABASE_URL` in `.env.local` to the host-accessible URL, such as `postgresql://docmind:<URL-encoded-password>@localhost:5432/docmind`. Ensure it uses the same password as `POSTGRES_PASSWORD` in `.env`.
2. Start only the development infrastructure. The development overlay publishes its ports to loopback; the production Compose file does not publish PostgreSQL or RustFS:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres rustfs
   ```

3. Install packages, apply migrations, optionally initialize the storage bucket, and run the development server:

   ```sh
   npm ci
   npm run db:migrate
   npm run storage:init
   npm run dev
   ```

   Open `http://localhost:3000`. Bucket initialization is idempotent and can be omitted; storage creates the private bucket when needed.

## Configuration and guides

- [Environment variable reference](docs/environment.md)
- [Embedding, chat, and OCR providers](docs/ai-providers.md)
- [Security and privacy](docs/security.md)
- [Backup, restore, and upgrades](docs/backup-restore.md)

## Limitations

- OCR is not built in. Scanned PDF pages and image text recognition need a configured online OCR provider; native text PDFs do not.
- Semantic search needs an embedding provider and indexed documents. Document chat additionally needs a chat provider. These can be different providers.
- Cloud AI providers may charge for use and have their own data retention and processing terms. Users are responsible for provider selection, credentials, billing, and review of those terms.
- Changing an embedding model or dimensions creates a different embedding configuration; existing documents may need re-embedding. See the [provider guide](docs/ai-providers.md).
- Browser fallback data is local to that browser profile and is not included in server backups.
- Public registration is enabled. There is no built-in invite-only or first-user administrator setup.
- This project has not been live-tested against every compatible provider or S3 service.

## Development checks

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run db:check
npm run build
```

These checks do not require paid AI provider keys. `npm run db:check` validates Drizzle migration history and does not apply migrations to a database.

## License

This project is licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for the full text. The license provides broad reuse rights and an express patent license, subject to its conditions.
