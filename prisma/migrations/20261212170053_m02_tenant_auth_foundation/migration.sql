-- CreateEnum
CREATE TYPE "tenant_status" AS ENUM ('PROVISIONING', 'ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "tenant_membership_status" AS ENUM ('INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "tenant_invitation_status" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" CITEXT NOT NULL,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "access_token" TEXT,
    "refresh_token" TEXT,
    "id_token" TEXT,
    "access_token_expires_at" TIMESTAMPTZ(6),
    "refresh_token_expires_at" TIMESTAMPTZ(6),
    "scope" TEXT,
    "password" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "ip_address" VARCHAR(45),
    "user_agent" TEXT,
    "user_id" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "membership_id" TEXT NOT NULL,
    "auth_version" INTEGER NOT NULL DEFAULT 1,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verifications" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "slug" CITEXT NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "status" "tenant_status" NOT NULL DEFAULT 'PROVISIONING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_profiles" (
    "tenant_id" UUID NOT NULL,
    "display_name" VARCHAR(160) NOT NULL,
    "legal_name" VARCHAR(200),
    "locale" VARCHAR(16) NOT NULL DEFAULT 'en',
    "time_zone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_profiles_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "tenant_settings" (
    "tenant_id" UUID NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "value" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_settings_pkey" PRIMARY KEY ("tenant_id","key")
);

-- CreateTable
CREATE TABLE "tenant_memberships" (
    "id" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "status" "tenant_membership_status" NOT NULL DEFAULT 'INVITED',
    "auth_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_invitations" (
    "id" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "membership_id" TEXT NOT NULL,
    "email" CITEXT NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "status" "tenant_invitation_status" NOT NULL DEFAULT 'PENDING',
    "invited_by_user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_provider_id_account_id_key" ON "accounts"("provider_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_key" ON "sessions"("token");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_tenant_id_membership_id_idx" ON "sessions"("tenant_id", "membership_id");

-- CreateIndex
CREATE INDEX "sessions_tenant_id_expires_at_idx" ON "sessions"("tenant_id", "expires_at");

-- CreateIndex
CREATE INDEX "verifications_identifier_idx" ON "verifications"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE INDEX "tenant_memberships_user_id_status_idx" ON "tenant_memberships"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_memberships_tenant_id_id_key" ON "tenant_memberships"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_memberships_tenant_id_id_user_id_key" ON "tenant_memberships"("tenant_id", "id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_memberships_tenant_id_user_id_key" ON "tenant_memberships"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_invitations_token_hash_key" ON "tenant_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "tenant_invitations_tenant_id_status_expires_at_idx" ON "tenant_invitations"("tenant_id", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_invitations_tenant_id_membership_id_key" ON "tenant_invitations"("tenant_id", "membership_id");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_membership_id_user_id_fkey" FOREIGN KEY ("tenant_id", "membership_id", "user_id") REFERENCES "tenant_memberships"("tenant_id", "id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_profiles" ADD CONSTRAINT "tenant_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_invitations" ADD CONSTRAINT "tenant_invitations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_invitations" ADD CONSTRAINT "tenant_invitations_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "tenant_memberships"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_invitations" ADD CONSTRAINT "tenant_invitations_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.users
  ADD CONSTRAINT users_email_is_normalized
  CHECK (email::text = lower(email::text));
ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_slug_is_normalized
  CHECK (slug::text = lower(slug::text));
ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_name_is_not_blank
  CHECK (length(btrim(name)) > 0);
ALTER TABLE public.tenant_profiles
  ADD CONSTRAINT tenant_profiles_display_name_is_not_blank
  CHECK (length(btrim(display_name)) > 0);
ALTER TABLE public.tenant_settings
  ADD CONSTRAINT tenant_settings_key_is_not_blank
  CHECK (length(btrim(key)) > 0);
ALTER TABLE public.tenant_memberships
  ADD CONSTRAINT tenant_memberships_auth_version_is_positive
  CHECK (auth_version > 0);
ALTER TABLE public.tenant_invitations
  ADD CONSTRAINT tenant_invitations_email_is_normalized
  CHECK (email::text = lower(email::text));
ALTER TABLE public.tenant_invitations
  ADD CONSTRAINT tenant_invitations_token_hash_is_sha256
  CHECK (token_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE public.sessions
  ADD CONSTRAINT sessions_expiry_is_bounded
  CHECK (expires_at <= absolute_expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.users, public.accounts, public.sessions, public.verifications
  TO humora_auth_runtime;
GRANT SELECT ON public.users TO humora_auth_bootstrap;
GRANT SELECT ON public.tenants, public.tenant_memberships, public.tenant_invitations
  TO humora_auth_bootstrap;
GRANT UPDATE ON public.tenant_memberships, public.tenant_invitations
  TO humora_auth_bootstrap;

GRANT SELECT ON public.tenants TO humora_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.tenant_profiles, public.tenant_settings
  TO humora_runtime;
GRANT SELECT, INSERT, UPDATE
  ON public.tenant_memberships, public.tenant_invitations
  TO humora_runtime;

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_tenant_scope ON public.tenants
  FOR ALL TO humora_runtime
  USING (id = humora_app.current_tenant_id())
  WITH CHECK (id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_profiles_tenant_scope ON public.tenant_profiles
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_settings_tenant_scope ON public.tenant_settings
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_memberships_tenant_scope ON public.tenant_memberships
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_invitations_tenant_scope ON public.tenant_invitations
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

GRANT USAGE ON SCHEMA humora_app TO humora_auth_runtime, humora_auth_bootstrap;
GRANT CREATE ON SCHEMA humora_app TO humora_auth_bootstrap;

CREATE OR REPLACE FUNCTION humora_app.resolve_auth_membership(
  p_tenant_id uuid,
  p_email citext
)
RETURNS TABLE (
  user_id text,
  tenant_id uuid,
  membership_id text,
  auth_version integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT membership.user_id, membership.tenant_id, membership.id, membership.auth_version
  FROM public.tenant_memberships AS membership
  JOIN public.tenants AS tenant ON tenant.id = membership.tenant_id
  JOIN public.users AS account ON account.id = membership.user_id
  WHERE membership.tenant_id = p_tenant_id
    AND account.email = p_email
    AND tenant.status = 'ACTIVE'
    AND (
      membership.status = 'ACTIVE'
      OR (
        membership.status = 'INVITED'
        AND EXISTS (
          SELECT 1
          FROM public.tenant_invitations AS invitation
          WHERE invitation.tenant_id = membership.tenant_id
            AND invitation.membership_id = membership.id
            AND invitation.email = p_email
            AND invitation.status = 'PENDING'
            AND invitation.expires_at > statement_timestamp()
        )
      )
    )
  LIMIT 1
$function$;

ALTER FUNCTION humora_app.resolve_auth_membership(uuid, citext)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_auth_membership(uuid, citext)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_auth_membership(uuid, citext)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.accept_tenant_invitation(
  p_token_hash text,
  p_email citext
)
RETURNS TABLE (
  tenant_id uuid,
  membership_id text,
  user_id text,
  auth_version integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  invitation_row public.tenant_invitations%ROWTYPE;
  membership_row public.tenant_memberships%ROWTYPE;
BEGIN
  SELECT invitation.*
  INTO invitation_row
  FROM public.tenant_invitations AS invitation
  JOIN public.tenant_memberships AS membership
    ON membership.tenant_id = invitation.tenant_id
   AND membership.id = invitation.membership_id
  JOIN public.tenants AS tenant ON tenant.id = invitation.tenant_id
  JOIN public.users AS account ON account.id = membership.user_id
  WHERE invitation.token_hash = p_token_hash
    AND invitation.email = p_email
    AND account.email = p_email
    AND invitation.status = 'PENDING'
    AND invitation.expires_at > statement_timestamp()
    AND membership.status = 'INVITED'
    AND tenant.status = 'ACTIVE'
  FOR UPDATE OF invitation, membership, tenant, account;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.tenant_memberships AS membership
  SET status = 'ACTIVE',
      auth_version = membership.auth_version + 1,
      updated_at = statement_timestamp()
  WHERE membership.tenant_id = invitation_row.tenant_id
    AND membership.id = invitation_row.membership_id
    AND membership.status = 'INVITED'
  RETURNING membership.* INTO membership_row;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.tenant_invitations AS invitation
  SET status = 'ACCEPTED',
      accepted_at = statement_timestamp(),
      updated_at = statement_timestamp()
  WHERE invitation.id = invitation_row.id
    AND invitation.status = 'PENDING';

  RETURN QUERY
  SELECT membership_row.tenant_id,
         membership_row.id,
         membership_row.user_id,
         membership_row.auth_version;
END
$function$;

ALTER FUNCTION humora_app.accept_tenant_invitation(text, citext)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.accept_tenant_invitation(text, citext)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.accept_tenant_invitation(text, citext)
  TO humora_auth_runtime;
