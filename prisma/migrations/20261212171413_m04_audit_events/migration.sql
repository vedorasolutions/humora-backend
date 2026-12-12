-- CreateTable
CREATE TABLE "tenant_audit_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "actor_membership_id" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "action" VARCHAR(128) NOT NULL,
    "target_type" VARCHAR(64),
    "target_id" TEXT,
    "request_id" VARCHAR(128),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_audit_events" (
    "id" UUID NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "target_tenant_id" UUID,
    "action" VARCHAR(128) NOT NULL,
    "target_type" VARCHAR(64),
    "target_id" TEXT,
    "request_id" VARCHAR(128),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tenant_audit_events_tenant_id_created_at_idx" ON "tenant_audit_events"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "tenant_audit_events_tenant_id_action_created_at_idx" ON "tenant_audit_events"("tenant_id", "action", "created_at");

-- CreateIndex
CREATE INDEX "system_audit_events_created_at_idx" ON "system_audit_events"("created_at");

-- CreateIndex
CREATE INDEX "system_audit_events_target_tenant_id_created_at_idx" ON "system_audit_events"("target_tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "system_audit_events_actor_user_id_created_at_idx" ON "system_audit_events"("actor_user_id", "created_at");

-- AddForeignKey
ALTER TABLE "tenant_audit_events" ADD CONSTRAINT "tenant_audit_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_audit_events" ADD CONSTRAINT "tenant_audit_events_tenant_id_actor_membership_id_actor_us_fkey" FOREIGN KEY ("tenant_id", "actor_membership_id", "actor_user_id") REFERENCES "tenant_memberships"("tenant_id", "id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_audit_events" ADD CONSTRAINT "system_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_audit_events" ADD CONSTRAINT "system_audit_events_target_tenant_id_fkey" FOREIGN KEY ("target_tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.tenant_audit_events
  ADD CONSTRAINT tenant_audit_events_action_is_normalized
  CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$');
ALTER TABLE public.tenant_audit_events
  ADD CONSTRAINT tenant_audit_events_metadata_is_bounded
  CHECK (metadata IS NULL OR pg_column_size(metadata) <= 8192);
ALTER TABLE public.system_audit_events
  ADD CONSTRAINT system_audit_events_action_is_normalized
  CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$');
ALTER TABLE public.system_audit_events
  ADD CONSTRAINT system_audit_events_metadata_is_bounded
  CHECK (metadata IS NULL OR pg_column_size(metadata) <= 8192);

GRANT SELECT, INSERT ON public.tenant_audit_events TO humora_runtime;
GRANT SELECT, INSERT ON public.system_audit_events TO humora_auth_runtime;
GRANT SELECT, INSERT ON public.tenant_audit_events, public.system_audit_events
  TO humora_auth_bootstrap;

ALTER TABLE public.tenant_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_audit_events_tenant_scope ON public.tenant_audit_events
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());
