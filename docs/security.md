# Security and privacy

DocMind is self-hosted software, not a hosted service. The operator controls the application server, PostgreSQL database, object storage, network exposure, backups, TLS termination, and system updates. Self-hosting does not by itself secure an installation or prevent configured cloud AI services from receiving document data.

## Application controls

- **Authentication:** Better Auth provides email/password authentication and PostgreSQL-backed sessions. Passwords must be at least 8 characters. Registration is enabled; there is no built-in invite-only mode or first-user administrator workflow.
- **User and workspace isolation:** Server-side repository operations scope document, page, chunk, embedding, OCR job, and conversation data to the authenticated user/workspace. Client-supplied IDs are not intended to grant access.
- **API authorization:** Backend API routes use session checks and ownership checks for protected operations. Document files are fetched through authorized routes or short-lived signed URLs after ownership validation.
- **CSRF and origin checks:** State-changing routes check browser origin/fetch metadata; auth mutations are also guarded. Configure the canonical `APP_URL`/`BETTER_AUTH_URL` and any additional trusted origins correctly.
- **Rate limiting:** Rate limits use PostgreSQL-backed buckets when the backend is configured. Limits are application controls, not a replacement for reverse-proxy rate limiting, firewall rules, or denial-of-service protection.
- **SSRF protection:** Configured provider HTTP requests validate public HTTPS destinations and DNS resolution, reject private/loopback/link-local/metadata addresses, and do not follow redirects automatically. This reduces SSRF risk; it is not a general-purpose network firewall.
- **File validation:** Uploads are size-limited and checked against supported PDF/PNG/JPEG signatures and metadata. File validation cannot guarantee that every accepted file is harmless. Keep the application and document processing dependencies updated.
- **Private object storage:** The Compose deployment keeps PostgreSQL and RustFS on the internal Docker network and does not publish their ports. The document bucket is private; access is mediated by the application. Protect storage credentials and backups.

## Provider credentials and encryption

Personal provider API keys and configured secret headers are encrypted in PostgreSQL using AES-256-GCM. Set and back up a dedicated `CREDENTIAL_ENCRYPTION_KEY`; otherwise the application derives an encryption key from `BETTER_AUTH_SECRET`. Do not change either key casually: stored provider credentials may become undecryptable. Store these secrets separately from database backups and limit access to the host and `.env` files.

Encryption at rest does not protect data from a compromised application host, a database administrator with access to the key, or the configured provider after data has been sent to it.

## Cloud AI data transmission

When a cloud capability is used:

- Embedding sends document chunks and search queries to the configured embedding provider.
- Chat sends the user prompt and retrieved document passages to the configured chat provider.
- OCR sends supported PDF/image content or rendered page images to the configured OCR provider, depending on the adapter.

These may be separate providers and separate API keys. Review each provider's retention, processing, region, and billing terms. Self-hosting DocMind does **not** mean document content is never sent to third parties.

## Prompt injection and model output

Retrieved document text is treated as untrusted context and sanitized/bounded before prompt construction. This is a mitigation, not a guarantee against prompt injection or model errors. Documents may contain instructions that influence model output; do not rely on an AI response as an authorization decision, and verify important answers against the cited source pages. Model output can be inaccurate or unsafe.

## Deployment recommendations

- Place the app behind a maintained HTTPS reverse proxy; the Compose app port binds to `127.0.0.1:3000` by default.
- Do not publish PostgreSQL, the S3 API, or RustFS Console to the public internet. Restrict host firewall and Docker access.
- Replace all example credentials with unique random secrets, use least-privilege storage credentials, and keep `.env` and backups private.
- Keep backups of both PostgreSQL and document objects, plus the auth/encryption secrets needed to restore them. Encrypt backups at rest and test recovery.
- Public registration is on by default. Restrict public access at the network/reverse-proxy layer if your deployment must be private.
