# Embedding, chat, and OCR providers

DocMind treats semantic embeddings, chat generation, and OCR as three separate integrations. Each capability can use a different cloud service, model, and API key. Configure a global default through environment variables, or allow users to save their own provider settings in the application. No AI provider is required to run the application, and there is no local inference runtime.

All three capabilities use online HTTP APIs. Provider support describes the adapter/request formats implemented in this repository; it is not a guarantee that every provider or model has been live-tested. Confirm the provider's endpoint, payload format, authentication requirements, model availability, billing, and data-processing terms yourself.

## Embeddings

Embeddings convert extracted document chunks and user search queries into vectors. DocMind stores document vectors in PostgreSQL `pgvector` and uses them for semantic search and retrieval-augmented chat.

- **Adapters:** `openai-compatible` for compatible `/embeddings` APIs, and `http` for configured JSON/HTTP formats (including adapter options for APIs such as Gemini embeddings and Cohere).
- **Global configuration:** `EMBEDDING_PROVIDER`, `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, and `EMBEDDING_DIMENSIONS` are the required core values when enabling a global provider. Endpoint path, timeout, batch size, normalization, headers, and adapter options are optional.
- **Personal configuration:** If `EMBEDDING_ALLOW_PERSONAL_PROVIDERS=true` (default), users can set personal credentials in settings. Credentials are encrypted before being saved.
- **Dimensions matter:** Set the exact vector dimensions returned by the selected model. Indexing and query embeddings must use a compatible model and dimensions.
- **Changing configuration:** A changed model, dimensions, or embedding version creates a different configuration fingerprint. Existing vectors remain associated with their previous collection; re-index/re-embed documents before expecting search results under the new configuration. Rotating only an API key does not itself require re-embedding if the model and vector behavior are unchanged.

## Chat LLM

The chat provider generates answers from the user's question and passages retrieved from selected, indexed documents. It is separate from the embedding provider.

- **Adapters:** `openai-compatible` chat completions and the generic `http` adapter for configured request and response formats.
- **Global configuration:** `CHAT_PROVIDER`, `CHAT_BASE_URL`, `CHAT_API_KEY`, and `CHAT_MODEL` are the required core values. Configure endpoint path, timeout, maximum output tokens, temperature, headers, and provider-specific options as needed.
- **Personal configuration:** If `CHAT_ALLOW_PERSONAL_PROVIDERS=true` (default), users can configure their own chat credentials separately from embedding credentials.
- A chat model must support text generation; an embedding model is not a chat model. Output length, latency, context limits, model availability, and provider billing vary.

## OCR

OCR recognizes text from scanned PDF pages and image uploads. Native text PDFs are extracted with PDF.js and do not require OCR. OCR is optional, but scanned pages and image text cannot be indexed as text until OCR has been configured and run.

- **Adapters:** `http` supports configured OCR HTTP request/response formats, including options used for Mistral OCR and OCR.space-style requests; `openai-compatible` supports vision chat-completion APIs when configured to return recognized text.
- **Global configuration:** `OCR_PROVIDER`, `OCR_BASE_URL`, and `OCR_API_KEY` are required together. `OCR_MODEL`, endpoint path, timeout, retry count, custom headers, and provider options are optional.
- **Personal configuration:** If `OCR_ALLOW_PERSONAL_PROVIDERS=true` (default), users can configure an OCR API key independently from chat and embedding.
- OCR may upload page images or the source PDF, depending on the selected adapter and options. Check the provider's supported inputs, limits, retention, privacy terms, and charges before enabling it.

## Provider security and costs

Provider endpoints must satisfy the application's HTTPS/public-address validation; loopback, private-network, and metadata endpoints are intentionally rejected. Do not put keys in source code, screenshots, issue reports, or committed `.env` files. Use personal settings or an untracked server environment file.

Providers may charge for each request. The application owner/operator and users are responsible for provider accounts, credentials, usage, and costs. Documents or extracted text may be transmitted to those providers when embedding, chat, or OCR is used; see [Security and privacy](security.md).
