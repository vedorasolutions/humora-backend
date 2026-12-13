CREATE TYPE "branch_status" AS ENUM ('ACTIVE', 'INACTIVE');

CREATE TABLE "branches" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "status" "branch_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "branches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tenant_membership_branches" (
    "tenant_id" UUID NOT NULL,
    "membership_id" TEXT NOT NULL,
    "branch_id" UUID NOT NULL,
    "assigned_by_user_id" TEXT NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tenant_membership_branches_pkey"
      PRIMARY KEY ("tenant_id", "membership_id", "branch_id")
);

CREATE UNIQUE INDEX "branches_tenant_id_id_key"
  ON "branches"("tenant_id", "id");
CREATE UNIQUE INDEX "branches_tenant_id_code_key"
  ON "branches"("tenant_id", "code");
CREATE INDEX "branches_tenant_id_status_idx"
  ON "branches"("tenant_id", "status");
CREATE INDEX "tenant_membership_branches_tenant_id_branch_id_idx"
  ON "tenant_membership_branches"("tenant_id", "branch_id");

ALTER TABLE "branches"
  ADD CONSTRAINT "branches_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tenant_membership_branches"
  ADD CONSTRAINT "tenant_membership_branches_tenant_id_membership_id_fkey"
  FOREIGN KEY ("tenant_id", "membership_id")
  REFERENCES "tenant_memberships"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tenant_membership_branches"
  ADD CONSTRAINT "tenant_membership_branches_tenant_id_branch_id_fkey"
  FOREIGN KEY ("tenant_id", "branch_id")
  REFERENCES "branches"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tenant_membership_branches"
  ADD CONSTRAINT "tenant_membership_branches_assigned_by_user_id_fkey"
  FOREIGN KEY ("assigned_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.branches
  ADD CONSTRAINT branches_code_is_normalized
  CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$');
ALTER TABLE public.branches
  ADD CONSTRAINT branches_name_is_not_blank
  CHECK (length(btrim(name)) > 0);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.branches,
  public.tenant_membership_branches TO humora_runtime;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches FORCE ROW LEVEL SECURITY;
CREATE POLICY branches_tenant_scope ON public.branches
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

ALTER TABLE public.tenant_membership_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_membership_branches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_membership_branches_tenant_scope
  ON public.tenant_membership_branches
  FOR ALL TO humora_runtime
  USING (tenant_id = humora_app.current_tenant_id())
  WITH CHECK (tenant_id = humora_app.current_tenant_id());

INSERT INTO public.permissions
  (code, scope, module, resource, action, description, sensitive, created_at)
VALUES
  ('tenant.members.read_all', 'TENANT', 'tenant', 'members', 'read_all', 'View members across all branches', false, statement_timestamp()),
  ('tenant.branches.read', 'TENANT', 'tenant', 'branches', 'read', 'View accessible branches', false, statement_timestamp()),
  ('tenant.branches.manage', 'TENANT', 'tenant', 'branches', 'manage', 'Manage all tenant branches', true, statement_timestamp())
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tenant_roles
  (id, tenant_id, code, name, description, is_system, created_at, updated_at)
SELECT 'builtin_' || tenant.id::text || '_' || role.code,
       tenant.id, role.code, role.name, role.description, true,
       statement_timestamp(), statement_timestamp()
FROM public.tenants AS tenant
CROSS JOIN (VALUES
  ('TENANT_ADMIN', 'Tenant Admin', 'Full administrative access within this tenant.'),
  ('HR_ADMIN', 'HR Admin', 'Manage tenant membership and settings across branches.'),
  ('MANAGER', 'Manager', 'Manage assigned-branch operations.'),
  ('EMPLOYEE', 'Employee', 'Standard tenant employee access.')
) AS role(code, name, description)
ON CONFLICT (tenant_id, code) DO NOTHING;

INSERT INTO public.tenant_role_permissions
  (tenant_id, role_id, permission_code, permission_scope, created_at)
SELECT role.tenant_id, role.id, permission.code, 'TENANT', statement_timestamp()
FROM public.tenant_roles AS role
JOIN public.permissions AS permission ON permission.scope = 'TENANT'
WHERE role.code = 'TENANT_ADMIN'
ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;

INSERT INTO public.tenant_role_permissions
  (tenant_id, role_id, permission_code, permission_scope, created_at)
SELECT role.tenant_id, role.id, permission.code, 'TENANT', statement_timestamp()
FROM public.tenant_roles AS role
JOIN public.permissions AS permission
  ON permission.scope = 'TENANT'
 AND permission.code IN (
   'tenant.members.read',
   'tenant.members.invite',
   'tenant.members.update',
   'tenant.members.read_all',
   'tenant.roles.read',
   'tenant.settings.read',
   'tenant.settings.update',
   'tenant.branches.read'
 )
WHERE role.code = 'HR_ADMIN'
ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;

INSERT INTO public.tenant_role_permissions
  (tenant_id, role_id, permission_code, permission_scope, created_at)
SELECT role.tenant_id, role.id, permission.code, 'TENANT', statement_timestamp()
FROM public.tenant_roles AS role
JOIN public.permissions AS permission
  ON permission.scope = 'TENANT'
 AND permission.code IN (
   'tenant.members.read',
   'tenant.roles.read',
   'tenant.settings.read',
   'tenant.branches.read'
 )
WHERE role.code = 'MANAGER'
ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;

INSERT INTO public.tenant_role_permissions
  (tenant_id, role_id, permission_code, permission_scope, created_at)
SELECT role.tenant_id, role.id, permission.code, 'TENANT', statement_timestamp()
FROM public.tenant_roles AS role
JOIN public.permissions AS permission
  ON permission.scope = 'TENANT'
 AND permission.code = 'tenant.settings.read'
WHERE role.code = 'EMPLOYEE'
ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;
