-- CreateEnum
CREATE TYPE "permission_scope" AS ENUM ('SYSTEM', 'TENANT');

-- CreateEnum
CREATE TYPE "system_administrator_status" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateTable
CREATE TABLE "permissions" (
    "code" VARCHAR(128) NOT NULL,
    "scope" "permission_scope" NOT NULL,
    "module" VARCHAR(64) NOT NULL,
    "resource" VARCHAR(64) NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "description" VARCHAR(300) NOT NULL,
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "tenant_roles" (
    "id" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_role_permissions" (
    "tenant_id" UUID NOT NULL,
    "role_id" TEXT NOT NULL,
    "permission_code" VARCHAR(128) NOT NULL,
    "permission_scope" "permission_scope" NOT NULL DEFAULT 'TENANT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_role_permissions_pkey" PRIMARY KEY ("tenant_id","role_id","permission_code")
);

-- CreateTable
CREATE TABLE "tenant_membership_roles" (
    "tenant_id" UUID NOT NULL,
    "membership_id" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "assigned_by_user_id" TEXT NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_membership_roles_pkey" PRIMARY KEY ("tenant_id","membership_id","role_id")
);

-- CreateTable
CREATE TABLE "system_roles" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "system_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_role_permissions" (
    "role_id" TEXT NOT NULL,
    "permission_code" VARCHAR(128) NOT NULL,
    "permission_scope" "permission_scope" NOT NULL DEFAULT 'SYSTEM',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_role_permissions_pkey" PRIMARY KEY ("role_id","permission_code")
);

-- CreateTable
CREATE TABLE "system_administrators" (
    "user_id" TEXT NOT NULL,
    "status" "system_administrator_status" NOT NULL DEFAULT 'ACTIVE',
    "auth_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "system_administrators_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "system_role_assignments" (
    "user_id" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "granted_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_role_assignments_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateIndex
CREATE INDEX "permissions_scope_module_idx" ON "permissions"("scope", "module");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_scope_code_key" ON "permissions"("scope", "code");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_roles_tenant_id_id_key" ON "tenant_roles"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_roles_tenant_id_code_key" ON "tenant_roles"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "tenant_membership_roles_tenant_id_role_id_idx" ON "tenant_membership_roles"("tenant_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "system_roles_code_key" ON "system_roles"("code");

-- AddForeignKey
ALTER TABLE "tenant_roles" ADD CONSTRAINT "tenant_roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_role_permissions" ADD CONSTRAINT "tenant_role_permissions_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "tenant_roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_role_permissions" ADD CONSTRAINT "tenant_role_permissions_permission_scope_permission_code_fkey" FOREIGN KEY ("permission_scope", "permission_code") REFERENCES "permissions"("scope", "code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_membership_roles" ADD CONSTRAINT "tenant_membership_roles_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "tenant_memberships"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_membership_roles" ADD CONSTRAINT "tenant_membership_roles_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "tenant_roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_membership_roles" ADD CONSTRAINT "tenant_membership_roles_assigned_by_user_id_fkey" FOREIGN KEY ("assigned_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_role_permissions" ADD CONSTRAINT "system_role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "system_roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_role_permissions" ADD CONSTRAINT "system_role_permissions_permission_scope_permission_code_fkey" FOREIGN KEY ("permission_scope", "permission_code") REFERENCES "permissions"("scope", "code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_administrators" ADD CONSTRAINT "system_administrators_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_role_assignments" ADD CONSTRAINT "system_role_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "system_administrators"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_role_assignments" ADD CONSTRAINT "system_role_assignments_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "system_roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_role_assignments" ADD CONSTRAINT "system_role_assignments_granted_by_user_id_fkey" FOREIGN KEY ("granted_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.permissions
  ADD CONSTRAINT permissions_code_matches_scope
  CHECK (
    (scope = 'SYSTEM' AND code LIKE 'system.%')
    OR (scope = 'TENANT' AND code LIKE 'tenant.%')
  );
ALTER TABLE public.tenant_roles
  ADD CONSTRAINT tenant_roles_code_is_normalized
  CHECK (code ~ '^[A-Z][A-Z0-9_]{0,63}$');
ALTER TABLE public.tenant_roles
  ADD CONSTRAINT tenant_roles_name_is_not_blank
  CHECK (length(btrim(name)) > 0);
ALTER TABLE public.tenant_role_permissions
  ADD CONSTRAINT tenant_role_permissions_are_tenant_scoped
  CHECK (permission_scope = 'TENANT');
ALTER TABLE public.system_role_permissions
  ADD CONSTRAINT system_role_permissions_are_system_scoped
  CHECK (permission_scope = 'SYSTEM');
ALTER TABLE public.system_roles
  ADD CONSTRAINT system_roles_code_is_normalized
  CHECK (code ~ '^[a-z][a-z0-9_]{0,63}$');
ALTER TABLE public.system_roles
  ADD CONSTRAINT system_roles_name_is_not_blank
  CHECK (length(btrim(name)) > 0);
ALTER TABLE public.system_administrators
  ADD CONSTRAINT system_administrators_auth_version_is_positive
  CHECK (auth_version > 0);

GRANT SELECT ON public.permissions TO humora_runtime, humora_auth_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.tenant_roles, public.tenant_role_permissions, public.tenant_membership_roles
  TO humora_runtime;
GRANT SELECT
  ON public.system_roles, public.system_role_permissions,
     public.system_administrators, public.system_role_assignments
  TO humora_auth_runtime;
GRANT SELECT
  ON public.permissions, public.tenant_roles, public.tenant_role_permissions,
     public.tenant_membership_roles, public.system_roles,
     public.system_role_permissions, public.system_administrators,
     public.system_role_assignments
  TO humora_auth_bootstrap;

ALTER TABLE public.tenant_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_roles_tenant_scope ON public.tenant_roles
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_role_permissions_tenant_scope ON public.tenant_role_permissions
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_membership_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_membership_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_membership_roles_tenant_scope ON public.tenant_membership_roles
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

CREATE OR REPLACE FUNCTION humora_app.protect_tenant_system_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF current_user = 'humora_runtime' THEN
    IF TG_OP = 'INSERT' AND NEW.is_system THEN
      RAISE EXCEPTION 'Runtime role cannot create built-in roles'
        USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'UPDATE' AND (OLD.is_system OR NEW.is_system) THEN
      RAISE EXCEPTION 'Runtime role cannot modify built-in roles'
        USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'DELETE' AND OLD.is_system THEN
      RAISE EXCEPTION 'Runtime role cannot delete built-in roles'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER tenant_roles_protect_system_roles
  BEFORE INSERT OR UPDATE OR DELETE ON public.tenant_roles
  FOR EACH ROW EXECUTE FUNCTION humora_app.protect_tenant_system_role();

INSERT INTO public.permissions
  (code, scope, module, resource, action, description, sensitive, created_at)
VALUES
  ('system.tenants.read', 'SYSTEM', 'system', 'tenants', 'read', 'View tenant records', false, statement_timestamp()),
  ('system.tenants.create', 'SYSTEM', 'system', 'tenants', 'create', 'Provision tenants', true, statement_timestamp()),
  ('system.tenants.update', 'SYSTEM', 'system', 'tenants', 'update', 'Update tenant configuration', true, statement_timestamp()),
  ('system.tenants.suspend', 'SYSTEM', 'system', 'tenants', 'suspend', 'Suspend or reactivate tenants', true, statement_timestamp()),
  ('system.administrators.read', 'SYSTEM', 'system', 'administrators', 'read', 'View system administrators', true, statement_timestamp()),
  ('system.administrators.manage', 'SYSTEM', 'system', 'administrators', 'manage', 'Manage system administrator access', true, statement_timestamp()),
  ('system.roles.read', 'SYSTEM', 'system', 'roles', 'read', 'View system roles', false, statement_timestamp()),
  ('system.roles.manage', 'SYSTEM', 'system', 'roles', 'manage', 'Manage system roles', true, statement_timestamp()),
  ('system.audit.read', 'SYSTEM', 'system', 'audit', 'read', 'View system audit records', true, statement_timestamp()),
  ('tenant.members.read', 'TENANT', 'tenant', 'members', 'read', 'View tenant memberships', false, statement_timestamp()),
  ('tenant.members.invite', 'TENANT', 'tenant', 'members', 'invite', 'Invite tenant members', true, statement_timestamp()),
  ('tenant.members.update', 'TENANT', 'tenant', 'members', 'update', 'Update tenant membership access', true, statement_timestamp()),
  ('tenant.members.revoke', 'TENANT', 'tenant', 'members', 'revoke', 'Revoke tenant membership access', true, statement_timestamp()),
  ('tenant.roles.read', 'TENANT', 'tenant', 'roles', 'read', 'View tenant roles and permissions', false, statement_timestamp()),
  ('tenant.roles.manage', 'TENANT', 'tenant', 'roles', 'manage', 'Manage tenant roles and permissions', true, statement_timestamp()),
  ('tenant.settings.read', 'TENANT', 'tenant', 'settings', 'read', 'View tenant settings', false, statement_timestamp()),
  ('tenant.settings.update', 'TENANT', 'tenant', 'settings', 'update', 'Update tenant settings', true, statement_timestamp())
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.system_roles
  (id, code, name, description, is_system, created_at, updated_at)
VALUES
  ('system_platform_admin', 'platform_admin', 'Platform administrator',
   'Built-in role for explicitly assigned platform administrators.',
   true, statement_timestamp(), statement_timestamp())
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.system_role_permissions
  (role_id, permission_code, permission_scope, created_at)
SELECT 'system_platform_admin', permission.code, 'SYSTEM', statement_timestamp()
FROM public.permissions AS permission
WHERE permission.scope = 'SYSTEM'
ON CONFLICT (role_id, permission_code) DO NOTHING;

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
  FOR UPDATE OF invitation, membership;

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
    AND EXISTS (
      SELECT 1
      FROM public.tenants AS tenant
      WHERE tenant.id = membership.tenant_id
        AND tenant.status = 'ACTIVE'
    )
    AND EXISTS (
      SELECT 1
      FROM public.users AS account
      WHERE account.id = membership.user_id
        AND account.email = p_email
    )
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

CREATE OR REPLACE FUNCTION humora_app.has_tenant_permission(
  p_tenant_id uuid,
  p_membership_id text,
  p_permission_code text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_memberships AS membership
    JOIN public.tenants AS tenant
      ON tenant.id = membership.tenant_id
    JOIN public.tenant_membership_roles AS membership_role
      ON membership_role.tenant_id = membership.tenant_id
     AND membership_role.membership_id = membership.id
    JOIN public.tenant_roles AS role
      ON role.tenant_id = membership_role.tenant_id
     AND role.id = membership_role.role_id
    JOIN public.tenant_role_permissions AS role_permission
      ON role_permission.tenant_id = role.tenant_id
     AND role_permission.role_id = role.id
    JOIN public.permissions AS permission
      ON permission.code = role_permission.permission_code
     AND permission.scope = role_permission.permission_scope
    WHERE membership.tenant_id = p_tenant_id
      AND membership.id = p_membership_id
      AND membership.status = 'ACTIVE'
      AND tenant.status = 'ACTIVE'
      AND permission.scope = 'TENANT'
      AND permission.code = p_permission_code
  )
$function$;

CREATE OR REPLACE FUNCTION humora_app.has_system_permission(
  p_user_id text,
  p_permission_code text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.system_administrators AS administrator
    JOIN public.system_role_assignments AS assignment
      ON assignment.user_id = administrator.user_id
    JOIN public.system_roles AS role
      ON role.id = assignment.role_id
    JOIN public.system_role_permissions AS role_permission
      ON role_permission.role_id = role.id
    JOIN public.permissions AS permission
      ON permission.code = role_permission.permission_code
     AND permission.scope = role_permission.permission_scope
    WHERE administrator.user_id = p_user_id
      AND administrator.status = 'ACTIVE'
      AND permission.scope = 'SYSTEM'
      AND permission.code = p_permission_code
  )
$function$;

ALTER FUNCTION humora_app.has_tenant_permission(uuid, text, text)
  OWNER TO humora_auth_bootstrap;
ALTER FUNCTION humora_app.has_system_permission(text, text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.has_tenant_permission(uuid, text, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION humora_app.has_system_permission(text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.has_tenant_permission(uuid, text, text)
  TO humora_auth_runtime;
GRANT EXECUTE ON FUNCTION humora_app.has_system_permission(text, text)
  TO humora_auth_runtime;
