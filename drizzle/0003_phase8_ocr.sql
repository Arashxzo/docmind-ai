CREATE TABLE "document_ocr_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total_target_pages" integer DEFAULT 0 NOT NULL,
	"completed_pages" integer DEFAULT 0 NOT NULL,
	"failed_pages" integer DEFAULT 0 NOT NULL,
	"target_page_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_error" text,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_ocr_jobs_document_id_unique" UNIQUE("document_id")
);
--> statement-breakpoint
CREATE TABLE "ocr_providers" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"display_name" text NOT NULL,
	"base_url" text NOT NULL,
	"endpoint_path" text DEFAULT '/ocr' NOT NULL,
	"encrypted_api_key" text,
	"api_key_hint" text,
	"model" text,
	"timeout_ms" integer DEFAULT 45000 NOT NULL,
	"max_retries" integer DEFAULT 2 NOT NULL,
	"encrypted_custom_headers" text,
	"custom_header_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_status" text,
	"last_test_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ocr_providers_owner_user_id_unique" UNIQUE("owner_user_id")
);
--> statement-breakpoint
ALTER TABLE "document_pages" ADD COLUMN "extraction_source" text DEFAULT 'native' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_pages" ADD COLUMN "ocr_status" text DEFAULT 'not_required' NOT NULL;--> statement-breakpoint
ALTER TABLE "document_pages" ADD COLUMN "ocr_error" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ocr_status" text DEFAULT 'not_required' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ocr_pages_total" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ocr_pages_completed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ocr_pages_failed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ocr_required_pages" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "document_ocr_jobs" ADD CONSTRAINT "document_ocr_jobs_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_ocr_jobs" ADD CONSTRAINT "document_ocr_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_ocr_jobs" ADD CONSTRAINT "document_ocr_jobs_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ocr_providers" ADD CONSTRAINT "ocr_providers_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ocr_providers" ADD CONSTRAINT "ocr_providers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doc_ocr_jobs_owner_status_idx" ON "document_ocr_jobs" USING btree ("owner_user_id","status");--> statement-breakpoint
CREATE INDEX "doc_ocr_jobs_workspace_idx" ON "document_ocr_jobs" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "ocr_providers_workspace_idx" ON "ocr_providers" USING btree ("workspace_id");