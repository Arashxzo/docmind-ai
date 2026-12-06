# Security Summary

**Reviewed Files**: 46
**Issues Resolved**: 10

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| SSRF & Redirect / DNS Bypass | `src/lib/security/ssrf.ts` | 1 | Provider HTTP clients checked basic hostname strings and lacked DNS resolution checks, redirect blocking, and hex-normalized IPv6 checks (`[::ffff:7f00:1]`, NAT64/6to4). | High | Fixed | Added unified SSRF validator blocking private IPv4/IPv6 ranges, resolving hostnames before `fetch`, disabling HTTP redirects (`redirect: 'manual'`), and capping response buffers. |
| Auth Route CSRF & Brute-Force Protection | `src/app/api/auth/[...all]/route.ts` | 15 | Auth `POST` handler delegated directly to Better Auth without same-origin enforcement or distributed request throttling. | High | Fixed | Enforced `assertSameOriginMutation` (checking `Sec-Fetch-Site`, `Origin`, `Referer`, and cookies missing origin context) and `enforceRateLimit({ scope: 'auth' })`. |
| Protocol-Relative Link & URL Param Safety | `src/components/chat/MarkdownRenderer.tsx` | 14 | `isSafeHref` permitted any URL starting with `/`, allowing protocol-relative `//example.com` links, and citation paths interpolated raw IDs. | Medium | Fixed | Rejected `//` and `/\` prefixes in `isSafeHref` and applied `encodeURIComponent` to citation `documentId` and `highlightId` parameters. |
| Prototype Traversal & Extra-Field Overwrite | `src/lib/embeddings/adapters/genericHttp.ts` | 18 | Custom dot-path extractors traversed inherited object properties, while `extraBody` and custom headers could overwrite `model`/`input` or inject forbidden headers. | High | Fixed | Replaced extractors with `readSafeDotPath` (`Object.hasOwn` checks), sanitized `extraBody`/`extraFields` with reserved-key filtering, and allowed only safe outbound headers. |
| Unbounded Request & Response Buffers | `src/lib/security/http.ts` | 190 | Route handlers parsed arbitrary JSON request sizes and provider HTTP clients buffered unbounded upstream payloads. | Medium | Fixed | Added streaming byte-capped `readBoundedJsonBody` (`413 PayloadTooLargeError`), bounded chat SSE buffers (`4 MB`), and capped object storage `getObjectBuffer` reads. |
| Active-File Rendering & Cache Headers | `src/app/api/documents/[id]/file/route.ts` | 64 | Proxied document binary responses omitted sandbox headers and attachment download toggle. | Medium | Fixed | Added `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, and `?download=1` `attachment` disposition. |
| Concurrent OCR Job Lock Race | `src/lib/ocr/pipeline.ts` | 576 | `processSingleOcrPageSubmission` performed async DB and config lookups before registering the active document lock in `activeMap`. | Medium | Fixed | Moved `activeMap.set` lock acquisition before async DB queries inside a `try/finally` block, preventing parallel submission races. |
| In-Memory-Only Rate Limiting | `src/lib/security/rateLimiter.ts` | 100 | Legacy chat/OCR rate limits used non-persistent process memory, resetting across worker restarts. | Medium | Fixed | Implemented PostgreSQL-backed atomic bucket increments (`rate_limits` table) with periodic pruning and graceful offline fallback. |
| Unsafe Avatar URL & Unvalidated Settings | `src/lib/repositories/postgresRepository.ts` | 917 | `upsertUserSettingsRecord` persisted unvalidated avatar URLs and arbitrary enum/null-byte strings and used non-atomic settings initialization. | Low | Fixed | Added `isValidSafeAvatarUrl` (`https:` or clean relative path), strict enum allowlists, `stripNullBytes`, and `onConflictDoNothing` fallback. |
| Dependency Audit (`esbuild` dev tooling) | `bun.lock` | 1 | `bun audit` flagged moderate advisory on `esbuild` (`drizzle-kit > esbuild`, `tsx > esbuild` dev-only server advisory; no production runtime exposure). | Low | Needs Follow-Up | Documented dev-tooling advisory scope (`tsx`/`drizzle-kit` only); production Next.js server does not expose `esbuild` dev server. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Credential Encryption at Rest | `src/lib/security/encryption.ts` | Provider API keys and custom headers are encrypted with AES-256-GCM using strict 12-byte IVs and 16-byte auth tags before PostgreSQL storage. |
| Secret Redaction in Logs & Errors | `src/lib/security/logger.ts` | Security logs and API error responses strip credential fields, bearer tokens, S3 signatures, and raw internal stack traces. |
| SQL & Vector Query Safety | `src/lib/rag/search.ts` | All pgvector similarity searches and repository filters use parameterized SQL placeholders (`$1..$N`) and strict `owner_user_id` + `workspace_id` scoping. |
| Prompt Injection Defense | `src/lib/chat/prompt.ts` | Untrusted PDF and OCR text strips control bytes and neutralizes XML-like boundary tags inside `<document_context>`. |
| Multi-Tenant Ownership Isolation | `src/lib/repositories/postgresRepository.ts` | Documents, pages, chunks, embeddings, OCR jobs, and conversations verify `ownerUserId` on every read, mutation, and delete. |

## PoC Verification

### 1. Hex-Encoded IPv6 SSRF & Redirect Bypass
#### Summary
| Field | Value |
|---|---|
| Issue Type | Server-Side Request Forgery |
| Impact | High |
| Affected File | `src/lib/security/ssrf.ts:1` |
| Test Scenario | `https://[::ffff:7f00:1]/v1/embeddings` or a public hostname resolving via DNS to `127.0.0.1` / `169.254.169.254` or returning HTTP `302` redirect |

#### How It Was Fixed
Normalized URL host parsing strips IPv6 brackets, parses hex-mapped IPv4-in-IPv6 (`::ffff:7f00:1`) and standard IPv4/IPv6 ranges, performs runtime DNS lookup before network fetches, and sets `redirect: 'manual'` on upstream provider requests.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted base URL `https://[::ffff:7f00:1]/v1` arrives at `PUT /api/embeddings/providers` | Enters provider config validation |
| 2 | `validatePublicProviderUrl` invokes `isBlockedIpAddress('::ffff:7f00:1')` in `src/lib/security/ssrf.ts` | Detects mapped loopback `127.0.0.1` and throws validation error |
| 3 | Final result | **Blocked with HTTP 400 (`INVALID_CONFIG`) before any outbound connection** |

#### Conclusion
**Fix Verified** - Neither IP literal obfuscation, private DNS records, nor HTTP redirects can reach loopback or cloud metadata endpoints from provider adapters.

---

### 2. Protocol-Relative Link & Malformed Citation ID in Chat Markdown
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Site Redirect / Unsafe Link Rendering |
| Impact | Medium |
| Affected File | `src/components/chat/MarkdownRenderer.tsx:14` |
| Test Scenario | Markdown `[Click](//evil.example/phish)` or `[Bad](javascript:alert(1))` in assistant output |

#### How It Was Fixed
`isSafeHref` explicitly rejects strings starting with `//` or `/\` even though they begin with `/`, and non-http(s) URLs render as plain text instead of anchor tags.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Markdown segment `[Click](//evil.example/phish)` enters `renderInlineSegments` | Extracts `href = "//evil.example/phish"` |
| 2 | `isSafeHref` checks `trimmed.startsWith('//')` at `src/components/chat/MarkdownRenderer.tsx:17` | Returns `false` |
| 3 | Final result | **Rendered as inert text `Click` with no `<a>` element** |

#### Conclusion
**Fix Verified** - Untrusted Markdown responses cannot render `javascript:`, `data:`, or protocol-relative `//` links.

---

### 3. Cookie-Authenticated Cross-Site CSRF Mutation on Auth Endpoint
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Site Request Forgery |
| Impact | High |
| Affected File | `src/app/api/auth/[...all]/route.ts:15` |
| Test Scenario | `POST /api/auth/sign-out` with `Origin: https://attacker.example` or `Sec-Fetch-Site: cross-site` |

#### How It Was Fixed
Added `assertSameOriginMutation` before delegating `POST` requests to Better Auth and required origin context when a `Cookie` header is present.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Cross-site `POST` reaches `src/app/api/auth/[...all]/route.ts:16` | Calls `assertSameOriginMutation(request)` |
| 2 | `src/lib/auth/security.ts:47` detects `sec-fetch-site: cross-site` or `Origin` host mismatch | Logs sanitized security event |
| 3 | Final result | **Rejected immediately with HTTP 403 (`FORBIDDEN_ORIGIN`)** |

#### Conclusion
**Fix Verified** - Cross-origin browser form submissions and scripts cannot trigger state-changing auth or workspace API actions.

---

### 4. Prototype Pollution & Reserved Payload Key Override in Provider Adapters
#### Summary
| Field | Value |
|---|---|
| Issue Type | Prototype Pollution & Outbound Parameter Injection |
| Impact | High |
| Affected File | `src/lib/security/http.ts:58` |
| Test Scenario | `providerOptions` containing `{"responseVectorPath":"__proto__.polluted"}` or `{"extraBody":{"model":"hijacked","__proto__":{"x":1}},"customHeaders":{"Host":"internal"}}` |

#### How It Was Fixed
`sanitizePlainJsonRecord` strips `__proto__`, `constructor`, and `prototype` keys recursively and drops reserved fields (`model`, `messages`, `input`, `stream`); `filterSafeCustomHeaders` drops hop-by-hop and sensitive headers (`Host`, `Cookie`); `readSafeDotPath` checks `Object.hasOwn`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Malicious `providerOptions` enters `PUT /api/*-providers` and adapter `buildRequest` | Passed through `sanitizePlainJsonRecord` |
| 2 | `src/lib/security/http.ts:110` drops dangerous/reserved keys; `readSafeDotPath` at line 159 aborts on `__proto__` | Returns sanitized plain object and `undefined` traversal |
| 3 | Final result | **Upstream model, messages, and headers remain unspoofed** |

#### Conclusion
**Fix Verified** - Custom provider configurations cannot pollute prototypes, override core inference parameters, or spoof restricted HTTP headers.
