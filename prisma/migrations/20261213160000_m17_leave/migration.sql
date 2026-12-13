BEGIN;
CREATE TABLE leave_type (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "name" text NOT NULL,
  "code" text NOT NULL,
  "description" text NOT NULL,
  "paid" boolean NOT NULL,
  "allocated" boolean NOT NULL,
  "active" boolean NOT NULL,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id,"code")
);
CREATE TABLE leave_policy (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "name" text NOT NULL,
  "created" timestamptz DEFAULT now() NOT NULL,
  UNIQUE(tenant_id,"id")
);
CREATE TABLE leave_rule (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,"policyId") REFERENCES leave_policy(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "policyId" uuid NOT NULL,
  FOREIGN KEY (tenant_id,"typeId") REFERENCES leave_type(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "typeId" uuid NOT NULL,
  "config" jsonb NOT NULL,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id,"policyId","typeId")
);
CREATE TABLE leave_config (
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  "month" integer NOT NULL,
  FOREIGN KEY (tenant_id,"policyId") REFERENCES leave_policy(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "policyId" uuid,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id)
);
CREATE TABLE leave_assignment (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,"employeeId") REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "employeeId" uuid NOT NULL,
  "cycle" date NOT NULL,
  FOREIGN KEY (tenant_id,"policyId") REFERENCES leave_policy(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "policyId" uuid NOT NULL,
  "joined" date NOT NULL,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id,"employeeId","cycle")
);
CREATE TABLE leave_application (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,"employeeId") REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "employeeId" uuid NOT NULL,
  "cycle" date NOT NULL,
  FOREIGN KEY (tenant_id,"policyId") REFERENCES leave_policy(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "policyId" uuid NOT NULL,
  FOREIGN KEY (tenant_id,"typeId") REFERENCES leave_type(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "typeId" uuid NOT NULL,
  "snapshot" jsonb NOT NULL,
  "start" date NOT NULL,
  "end" date NOT NULL,
  "part" text NOT NULL,
  "days" numeric(10,4) NOT NULL,
  "reason" text NOT NULL,
  "status" text NOT NULL,
  "cancelling" boolean NOT NULL,
  "fileId" uuid,
  "filename" text,
  "mime" text,
  "created" timestamptz DEFAULT now() NOT NULL,
  "actor" text NOT NULL,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id,"id","employeeId")
);
CREATE TABLE leave_slot (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,"employeeId") REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "employeeId" uuid NOT NULL,
  FOREIGN KEY (tenant_id,"applicationId","employeeId") REFERENCES leave_application(tenant_id,id,"employeeId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "applicationId" uuid NOT NULL,
  "day" date NOT NULL,
  "part" text NOT NULL,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id,"employeeId","day","part")
);
CREATE TABLE leave_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,"employeeId") REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "employeeId" uuid NOT NULL,
  "cycle" date NOT NULL,
  FOREIGN KEY (tenant_id,"typeId") REFERENCES leave_type(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "typeId" uuid NOT NULL,
  FOREIGN KEY (tenant_id,"applicationId") REFERENCES leave_application(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "applicationId" uuid,
  "kind" text NOT NULL,
  "amount" numeric(10,4) NOT NULL,
  "period" date,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "created" timestamptz DEFAULT now() NOT NULL,
  UNIQUE(tenant_id,"id"),
  UNIQUE(tenant_id,"employeeId","cycle","typeId","period"),
  UNIQUE(tenant_id,"applicationId","kind")
);
CREATE TABLE leave_event (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,"applicationId") REFERENCES leave_application(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "applicationId" uuid NOT NULL,
  "action" text NOT NULL,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "created" timestamptz DEFAULT now() NOT NULL,
  UNIQUE(tenant_id,"id")
);

ALTER TABLE leave_config ADD CHECK (month BETWEEN 1 AND 12);
ALTER TABLE leave_application ADD CHECK ("end" >= start AND days > 0 AND status IN ('Pending','Approved','Withdrawn','Rejected','Cancelled'));
ALTER TABLE leave_slot ADD CHECK (part IN ('AM','PM'));
ALTER TABLE leave_entry ADD CHECK (
 (kind = 'Credit' AND period IS NOT NULL AND "applicationId" IS NULL AND amount > 0)
 OR (kind = 'Adjustment' AND period IS NULL AND "applicationId" IS NULL AND amount <> 0)
 OR (kind IN ('Reserve','Use') AND period IS NULL AND "applicationId" IS NOT NULL AND amount > 0)
 OR (kind IN ('Release','Restore') AND period IS NULL AND "applicationId" IS NOT NULL AND amount < 0)
);

DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['leave_type','leave_policy','leave_rule','leave_config','leave_assignment','leave_application','leave_slot','leave_entry','leave_event'] LOOP
 EXECUTE format('GRANT SELECT,INSERT ON %I TO humora_runtime',relation);
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',relation);
 EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id = humora_app.current_tenant_id()) WITH CHECK (tenant_id = humora_app.current_tenant_id())',relation);
 END LOOP;
END $$;
GRANT UPDATE (status,cancelling) ON leave_application TO humora_runtime;
GRANT UPDATE ON leave_config,leave_type,leave_assignment TO humora_runtime;
GRANT DELETE ON leave_slot,leave_type TO humora_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON leave_entry,leave_event,leave_policy,leave_rule FROM humora_runtime;

INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at)
SELECT 'tenant.leave.' || action,'TENANT','tenant','leave',action,'Leave ' || action,true,now()
FROM (VALUES ('manage'),('approve')) AS grants(action);
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT r.tenant_id,r.id,p.code,'TENANT',now() FROM tenant_roles r CROSS JOIN permissions p
WHERE r.is_system AND r.code IN ('TENANT_ADMIN','HR_ADMIN') AND p.code IN ('tenant.leave.manage','tenant.leave.approve')
ON CONFLICT DO NOTHING;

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
     'tenant.employees.read',
     'tenant.employees.manage',
     'tenant.employees.export',
     'tenant.employees.private',
     'tenant.employees.lifecycle',
     'tenant.employees.separate',
     'tenant.documents.read',
     'tenant.documents.manage',
     'tenant.documents.configure',
     'tenant.documents.confidential',
     'tenant.documents.verify',
     'tenant.leave.manage',
     'tenant.leave.approve',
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
COMMIT;
