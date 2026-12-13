CREATE OR REPLACE FUNCTION humora_app.initialize_tenant_roles(
  p_tenant_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public.tenant_roles
    (id, tenant_id, code, name, description, is_system, created_at, updated_at)
  VALUES
    ('builtin_' || p_tenant_id::text || '_TENANT_ADMIN', p_tenant_id,
     'TENANT_ADMIN', 'Tenant Admin',
     'Full administrative access within this tenant.', true,
     statement_timestamp(), statement_timestamp()),
    ('builtin_' || p_tenant_id::text || '_HR_ADMIN', p_tenant_id,
     'HR_ADMIN', 'HR Admin',
     'Manage tenant membership and settings across branches.', true,
     statement_timestamp(), statement_timestamp()),
    ('builtin_' || p_tenant_id::text || '_MANAGER', p_tenant_id,
     'MANAGER', 'Manager',
     'Manage assigned-branch operations.', true,
     statement_timestamp(), statement_timestamp()),
    ('builtin_' || p_tenant_id::text || '_EMPLOYEE', p_tenant_id,
     'EMPLOYEE', 'Employee',
     'Standard tenant employee access.', true,
     statement_timestamp(), statement_timestamp())
  ON CONFLICT (tenant_id, code) DO NOTHING;

  INSERT INTO public.tenant_role_permissions
    (tenant_id, role_id, permission_code, permission_scope, created_at)
  SELECT p_tenant_id, role.id, permission.code, 'TENANT',
         statement_timestamp()
  FROM public.tenant_roles AS role
  JOIN public.permissions AS permission ON permission.scope = 'TENANT'
  WHERE role.tenant_id = p_tenant_id
    AND role.code = 'TENANT_ADMIN'
  ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;

  INSERT INTO public.tenant_role_permissions
    (tenant_id, role_id, permission_code, permission_scope, created_at)
  SELECT p_tenant_id, role.id, permission.code, 'TENANT',
         statement_timestamp()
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
  WHERE role.tenant_id = p_tenant_id
    AND role.code = 'HR_ADMIN'
  ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;

  INSERT INTO public.tenant_role_permissions
    (tenant_id, role_id, permission_code, permission_scope, created_at)
  SELECT p_tenant_id, role.id, permission.code, 'TENANT',
         statement_timestamp()
  FROM public.tenant_roles AS role
  JOIN public.permissions AS permission
    ON permission.scope = 'TENANT'
   AND permission.code IN (
     'tenant.members.read',
     'tenant.roles.read',
     'tenant.settings.read',
     'tenant.branches.read'
   )
  WHERE role.tenant_id = p_tenant_id
    AND role.code = 'MANAGER'
  ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;

  INSERT INTO public.tenant_role_permissions
    (tenant_id, role_id, permission_code, permission_scope, created_at)
  SELECT p_tenant_id, role.id, permission.code, 'TENANT',
         statement_timestamp()
  FROM public.tenant_roles AS role
  JOIN public.permissions AS permission
    ON permission.scope = 'TENANT'
   AND permission.code = 'tenant.settings.read'
  WHERE role.tenant_id = p_tenant_id
    AND role.code = 'EMPLOYEE'
  ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING;
END
$function$;

REVOKE ALL ON FUNCTION humora_app.initialize_tenant_roles(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION humora_app.initialize_roles_after_tenant_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  PERFORM humora_app.initialize_tenant_roles(NEW.id);
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION humora_app.initialize_roles_after_tenant_insert()
  FROM PUBLIC;

CREATE TRIGGER tenants_initialize_default_roles
  AFTER INSERT ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION humora_app.initialize_roles_after_tenant_insert();

DO $block$
DECLARE
  tenant_row record;
BEGIN
  FOR tenant_row IN SELECT id FROM public.tenants LOOP
    PERFORM humora_app.initialize_tenant_roles(tenant_row.id);
  END LOOP;
END
$block$;
