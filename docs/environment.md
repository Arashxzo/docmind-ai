# Environment variables

Copy `.env.example` to `.env` for Docker Compose and to `.env.local` for local Node.js development. Keep both files out of version control. The application reads these values server-side; it does not require AI credentials just to start.

For Docker Compose, `.env` is used both for Compose interpolation and as the application container's environment file. Compose overrides `DATABASE_URL` and `S3_ENDPOINT` inside the application container so it connects to the `postgres` and `rustfs` services. The example's `localhost` URLs are for local development.

## Application settings

| Variable | Required? | Purpose and example |
| --- | --- | --- |
| `DATABASE_URL` | Required for backend mode; required by Compose | PostgreSQL URL. Local example: `postgresql://docmind:<URL-encoded-password>@localhost:5432/docmind`. Compose builds the internal URL automatically. |
| `APP_URL` | Optional in the code; required by Compose | Canonical public app URL, e.g. `https://docs.example.com`. |
| `BETTER_AUTH_URL` | Optional in the code if `APP_URL` is set; required by Compose | Better Auth base URL; set to the canonical public URL. |
| `BETTER_AUTH_SECRET` | Required for authentication; Compose requires it | Random secret of at least 32 characters. Generate a unique value; do not reuse the example. |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Optional | Comma-separated additional browser origins, e.g. `https://admin.example.com`. |
| `CREDENTIAL_ENCRYPTION_KEY` | Optional but recommended | Dedicated random value of at least 32 characters for AES-256-GCM provider credential encryption. Keep it stable and backed up. If unset, the key is derived from `BETTER_AUTH_SECRET`. |
| `ENCRYPTION_KEY` | Optional legacy alias | Accepted only when `CREDENTIAL_ENCRYPTION_KEY` is unset. Prefer the canonical variable above. |

Compose also reads `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` to initialize PostgreSQL. They default to `docmind`, a required random password, and `docmind`, respectively. The password is used to construct the internal database URL; use URL-safe characters (for example, a hex-encoded random value) or URL-encode reserved characters in manually configured database URLs.

## S3-compatible document storage

| Variable | Required? | Purpose and example |
| --- | --- | --- |
| `S3_ENDPOINT` | Optional for AWS S3; required by Compose internally | Custom S3 API endpoint. Development example: `http://localhost:9000`. Compose sets `http://rustfs:9000` for the application. |
| `S3_REGION` | Optional | S3 signing region; defaults to `us-east-1`. |
| `S3_BUCKET` | Required for backend mode; Compose defaults to `docmind-pdfs` | Private bucket used for original document files. |
| `S3_ACCESS_KEY_ID` | Required for backend mode; required by Compose | S3-compatible access key; Compose uses it for RustFS and the application. |
| `S3_SECRET_ACCESS_KEY` | Required for backend mode; required by Compose | S3-compatible secret key; Compose uses it for RustFS and the application. |
| `S3_FORCE_PATH_STYLE` | Optional | Force path-style S3 addressing; defaults to `true` when `S3_ENDPOINT` is set. Compose sets it to `true`. |

## Optional global AI provider defaults

Each capability is configured independently. Set all required core values for a capability to enable its global provider; leaving the group empty is valid. Users may instead add personal credentials in settings when the matching `*_ALLOW_PERSONAL_PROVIDERS` setting is enabled (default `true`). See [AI provider configuration](ai-providers.md) for adapter behavior.

| Variable(s) | Required? | Purpose and safe example |
| --- | --- | --- |
| `EMBEDDING_ALLOW_PERSONAL_PROVIDERS` | Optional | Allow personal embedding providers; default `true`. |
| `EMBEDDING_PROVIDER`, `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS` | Optional group | Required together to enable the global embedding provider. Example adapter `openai-compatible`, HTTPS API base URL, key supplied privately, model name, dimensions `1536`. |
| `EMBEDDING_DISPLAY_NAME` | Optional | Friendly settings label. |
| `EMBEDDING_ENDPOINT_PATH` | Optional | Endpoint path; defaults to `/embeddings`. |
| `EMBEDDING_TIMEOUT` | Optional | Request timeout in milliseconds; defaults to `30000`. |
| `EMBEDDING_BATCH_SIZE` | Optional | Chunks per provider request; defaults to `32`. |
| `EMBEDDING_NORMALIZATION` | Optional | `none` or `l2`; defaults to `none`. |
| `EMBEDDING_VERSION` | Optional | Provider configuration version tag; defaults to `v1`. |
| `EMBEDDING_CUSTOM_HEADERS` | Optional | JSON object of extra headers. Do not commit credentials in this value. |
| `EMBEDDING_PROVIDER_OPTIONS` | Optional | JSON object for adapter-specific request/response behavior. |
| `CHAT_ALLOW_PERSONAL_PROVIDERS` | Optional | Allow personal chat providers; default `true`. |
| `CHAT_PROVIDER`, `CHAT_BASE_URL`, `CHAT_API_KEY`, `CHAT_MODEL` | Optional group | Required together to enable a global chat provider. |
| `CHAT_DISPLAY_NAME` | Optional | Friendly settings label. |
| `CHAT_ENDPOINT_PATH` | Optional | Endpoint path; defaults to `/chat/completions`. |
| `CHAT_TIMEOUT` | Optional | Request timeout in milliseconds; defaults to `60000`. |
| `CHAT_MAX_OUTPUT_TOKENS` | Optional | Maximum generated output tokens; defaults to `1200`. |
| `CHAT_TEMPERATURE` | Optional | Sampling temperature from `0` to `2`; defaults to `0.2`. |
| `CHAT_CUSTOM_HEADERS` | Optional | JSON object of extra headers. Do not commit credentials in this value. |
| `CHAT_PROVIDER_OPTIONS` | Optional | JSON object for adapter-specific request/response behavior. |
| `OCR_ALLOW_PERSONAL_PROVIDERS` | Optional | Allow personal OCR providers; default `true`. |
| `OCR_PROVIDER`, `OCR_BASE_URL`, `OCR_API_KEY` | Optional group | Required together to enable a global OCR provider. |
| `OCR_DISPLAY_NAME` | Optional | Friendly settings label. |
| `OCR_ENDPOINT_PATH` | Optional | Endpoint path; defaults to `/ocr` (`/chat/completions` for `openai-compatible`). |
| `OCR_MODEL` | Optional | Provider's OCR or vision model name. |
| `OCR_TIMEOUT` | Optional | OCR request timeout in milliseconds; defaults to `45000`. |
| `OCR_MAX_RETRIES` | Optional | Retry attempts; defaults to `2`. |
| `OCR_CUSTOM_HEADERS` | Optional | JSON object of extra headers. Do not commit credentials in this value. |
| `OCR_PROVIDER_OPTIONS` | Optional | JSON object for adapter-specific request formats and response parsing. |

## OCR limits

These settings are optional and have safe defaults in the application.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OCR_MAX_FILE_SIZE_BYTES` | `26214400` | Maximum accepted upload size (25 MiB). |
| `OCR_MAX_PAGES` | `100` | Maximum document pages processed for OCR. |
| `OCR_MIN_NATIVE_PAGE_CHARS` | `25` | Minimum extracted text characters before a PDF page is considered to need OCR. |

## Rate limiting

Rate limiting is enabled by default and uses PostgreSQL buckets when the backend is available. These variables are optional; counts are per configured window.

| Variable | Default | Scope |
| --- | --- | --- |
| `RATE_LIMIT_ENABLED` | `true` | Enable rate limiting. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window duration. |
| `RATE_LIMIT_AUTH_PER_WINDOW` | `20` | Authentication mutations. |
| `RATE_LIMIT_CHAT_PER_WINDOW` | `25` | Chat requests per user. |
| `RATE_LIMIT_UPLOAD_PER_WINDOW` | `20` | Upload and presign requests per user. |
| `RATE_LIMIT_INGESTION_PER_WINDOW` | `30` | Ingestion requests per user. |
| `RATE_LIMIT_EMBEDDING_PER_WINDOW` | `25` | Embedding requests per user. |
| `RATE_LIMIT_OCR_PER_WINDOW` | `20` | OCR requests per user. |
| `RATE_LIMIT_PROVIDER_TEST_PER_WINDOW` | `15` | Provider connection tests per user. |
| `RATE_LIMIT_SEARCH_PER_WINDOW` | `60` | Semantic search requests per user. |

The app also uses standard `NODE_ENV`, `HOSTNAME`, and `PORT` runtime settings. The Docker image sets these for production; they are not DocMind-specific provider settings.
