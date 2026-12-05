CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "document_chunk_embeddings" (
	"id" text PRIMARY KEY NOT NULL,
	"collection_id" text NOT NULL,
	"document_id" text NOT NULL,
	"chunk_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"config_fingerprint" text NOT NULL,
	"embedding_version" text DEFAULT 'v1' NOT NULL,
	"content_hash" text NOT NULL,
	"embedding" vector,
	"status" text DEFAULT 'ready' NOT NULL,
	"error_message" text,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_embedding_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"config_fingerprint" text NOT NULL,
	"provider_id" text NOT NULL,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total_chunks" integer DEFAULT 0 NOT NULL,
	"embedded_chunks" integer DEFAULT 0 NOT NULL,
	"failed_chunks" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embedding_collections" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"config_fingerprint" text NOT NULL,
	"embedding_version" text DEFAULT 'v1' NOT NULL,
	"normalization_strategy" text DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embedding_providers" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"display_name" text NOT NULL,
	"base_url" text NOT NULL,
	"endpoint_path" text DEFAULT '/embeddings' NOT NULL,
	"encrypted_api_key" text,
	"api_key_hint" text,
	"model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"timeout_ms" integer DEFAULT 30000 NOT NULL,
	"batch_size" integer DEFAULT 32 NOT NULL,
	"encrypted_custom_headers" text,
	"custom_header_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"normalization_strategy" text DEFAULT 'none' NOT NULL,
	"embedding_version" text DEFAULT 'v1' NOT NULL,
	"config_fingerprint" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_status" text,
	"last_test_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedding_providers_owner_user_id_unique" UNIQUE("owner_user_id")
);
--> statement-breakpoint
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_collection_id_embedding_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."embedding_collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_chunk_id_document_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."document_chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_embedding_jobs" ADD CONSTRAINT "document_embedding_jobs_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_embedding_jobs" ADD CONSTRAINT "document_embedding_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_embedding_jobs" ADD CONSTRAINT "document_embedding_jobs_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_embedding_jobs" ADD CONSTRAINT "document_embedding_jobs_collection_id_embedding_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."embedding_collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_collections" ADD CONSTRAINT "embedding_collections_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_collections" ADD CONSTRAINT "embedding_collections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_providers" ADD CONSTRAINT "embedding_providers_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_providers" ADD CONSTRAINT "embedding_providers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "doc_chunk_embeddings_chunk_fp_uniq" ON "document_chunk_embeddings" USING btree ("chunk_id","config_fingerprint");--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_search_scope_idx" ON "document_chunk_embeddings" USING btree ("owner_user_id","workspace_id","config_fingerprint","dimensions","status");--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_doc_fp_idx" ON "document_chunk_embeddings" USING btree ("document_id","config_fingerprint","status");--> statement-breakpoint
CREATE UNIQUE INDEX "doc_embedding_jobs_doc_fp_uniq" ON "document_embedding_jobs" USING btree ("document_id","config_fingerprint");--> statement-breakpoint
CREATE INDEX "doc_embedding_jobs_owner_ws_fp_idx" ON "document_embedding_jobs" USING btree ("owner_user_id","workspace_id","config_fingerprint");--> statement-breakpoint
CREATE INDEX "doc_embedding_jobs_owner_status_idx" ON "document_embedding_jobs" USING btree ("owner_user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "embedding_collections_owner_ws_fp_uniq" ON "embedding_collections" USING btree ("owner_user_id","workspace_id","config_fingerprint");--> statement-breakpoint
CREATE INDEX "embedding_collections_owner_idx" ON "embedding_collections" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "embedding_providers_workspace_idx" ON "embedding_providers" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "embedding_providers_fingerprint_idx" ON "embedding_providers" USING btree ("config_fingerprint");--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_hnsw_384_idx" ON "document_chunk_embeddings" USING hnsw ((embedding::vector(384)) vector_cosine_ops) WHERE status = 'ready' AND dimensions = 384;--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_hnsw_512_idx" ON "document_chunk_embeddings" USING hnsw ((embedding::vector(512)) vector_cosine_ops) WHERE status = 'ready' AND dimensions = 512;--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_hnsw_768_idx" ON "document_chunk_embeddings" USING hnsw ((embedding::vector(768)) vector_cosine_ops) WHERE status = 'ready' AND dimensions = 768;--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_hnsw_1024_idx" ON "document_chunk_embeddings" USING hnsw ((embedding::vector(1024)) vector_cosine_ops) WHERE status = 'ready' AND dimensions = 1024;--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_hnsw_1536_idx" ON "document_chunk_embeddings" USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE status = 'ready' AND dimensions = 1536;--> statement-breakpoint
CREATE INDEX "doc_chunk_embeddings_hnsw_3072_idx" ON "document_chunk_embeddings" USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops) WHERE status = 'ready' AND dimensions = 3072;