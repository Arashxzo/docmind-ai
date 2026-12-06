CREATE TABLE "chat_providers" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"display_name" text NOT NULL,
	"base_url" text NOT NULL,
	"endpoint_path" text DEFAULT '/chat/completions' NOT NULL,
	"encrypted_api_key" text,
	"api_key_hint" text,
	"model" text NOT NULL,
	"timeout_ms" integer DEFAULT 60000 NOT NULL,
	"max_output_tokens" integer DEFAULT 1200 NOT NULL,
	"temperature" double precision DEFAULT 0.2 NOT NULL,
	"encrypted_custom_headers" text,
	"custom_header_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_status" text,
	"last_test_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_providers_owner_user_id_unique" UNIQUE("owner_user_id")
);
--> statement-breakpoint
ALTER TABLE "chat_providers" ADD CONSTRAINT "chat_providers_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_providers" ADD CONSTRAINT "chat_providers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_providers_workspace_idx" ON "chat_providers" USING btree ("workspace_id");