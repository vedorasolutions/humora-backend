BEGIN;
ALTER TABLE departments ADD UNIQUE (tenant_id,id);
ALTER TABLE designations ADD UNIQUE (tenant_id,id);
ALTER TABLE employment_types ADD UNIQUE (tenant_id,id);
ALTER TABLE grades ADD UNIQUE (tenant_id,id);
ALTER TABLE shifts ADD UNIQUE (tenant_id,id);
ALTER TABLE banks ADD UNIQUE (tenant_id,id);

CREATE TABLE employees (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  code text NOT NULL,
  first_name text NOT NULL,
  last_name text,
  joining_date date NOT NULL,
  status text NOT NULL,
  branch_id uuid NOT NULL,
  department_id uuid,
  designation_id uuid,
  employment_type_id uuid,
  grade_id uuid,
  shift_id uuid,
  bank_id uuid,
  manager_id uuid,
  heads_department_id uuid,
  membership_id text,
  portal_email text,
  profile jsonb NOT NULL,
  secrets text,
  photo_id uuid,
  photo_mime text,
  photo_size integer,
  last_working_date date,
  separation_type text,
  reason text,
  revision integer NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, membership_id),
  UNIQUE (tenant_id, heads_department_id)
);

CREATE TABLE employment_events (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  actor text NOT NULL,
  summary text NOT NULL,
  created_at timestamptz default now() NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE document_categories (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  name citext NOT NULL,
  description text NOT NULL,
  active boolean NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE document_types (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  category_id uuid NOT NULL,
  name citext NOT NULL,
  description text NOT NULL,
  owner text NOT NULL,
  mandatory boolean NOT NULL,
  verify boolean NOT NULL,
  issue_required boolean NOT NULL,
  expiry_required boolean NOT NULL,
  confidential boolean NOT NULL,
  active boolean NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE documents (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  type_id uuid NOT NULL,
  employee_id uuid,
  archived boolean NOT NULL,
  all_branches boolean NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE document_branches (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, branch_id)
);

CREATE TABLE document_versions (
  id uuid NOT NULL PRIMARY KEY,
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  version integer NOT NULL,
  uploader text NOT NULL,
  reviewer text,
  status text NOT NULL,
  rejection text,
  issue date,
  expiry date,
  filename text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  created_at timestamptz default now() NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, version)
);

ALTER TABLE employees ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,department_id) REFERENCES departments(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,designation_id) REFERENCES designations(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,employment_type_id) REFERENCES employment_types(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,grade_id) REFERENCES grades(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,shift_id) REFERENCES shifts(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,bank_id) REFERENCES banks(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,manager_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,heads_department_id) REFERENCES departments(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employees ADD FOREIGN KEY (tenant_id,membership_id) REFERENCES tenant_memberships(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employment_events ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE employment_events ADD FOREIGN KEY (tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_categories ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_types ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_types ADD FOREIGN KEY (tenant_id,category_id) REFERENCES document_categories(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE documents ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE documents ADD FOREIGN KEY (tenant_id,type_id) REFERENCES document_types(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE documents ADD FOREIGN KEY (tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_branches ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_branches ADD FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_branches ADD FOREIGN KEY (tenant_id,branch_id) REFERENCES branches(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_versions ADD FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE document_versions ADD FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE SEQUENCE employee_number;
GRANT USAGE ON employee_number TO humora_runtime;
DO $$
DECLARE
  relation TEXT;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
  'employees',
  'employment_events',
  'document_categories',
  'document_types',
  'documents',
  'document_branches',
  'document_versions'
]
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO humora_runtime', relation);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime
      USING (tenant_id = humora_app.current_tenant_id())
      WITH CHECK (tenant_id = humora_app.current_tenant_id())', relation);
  END LOOP;
END $$;

INSERT INTO permissions (code,scope,module,resource,action,description,sensitive,created_at) VALUES
('tenant.employees.read','TENANT','tenant','employees','read','employees • read',true,now()),
('tenant.employees.manage','TENANT','tenant','employees','manage','employees • manage',true,now()),
('tenant.employees.export','TENANT','tenant','employees','export','employees • export',true,now()),
('tenant.employees.private','TENANT','tenant','employees','private','employees • private',true,now()),
('tenant.employees.lifecycle','TENANT','tenant','employees','lifecycle','employees • lifecycle',true,now()),
('tenant.employees.separate','TENANT','tenant','employees','separate','employees • separate',true,now()),
('tenant.documents.read','TENANT','tenant','documents','read','documents • read',true,now()),
('tenant.documents.manage','TENANT','tenant','documents','manage','documents • manage',true,now()),
('tenant.documents.configure','TENANT','tenant','documents','configure','documents • configure',true,now()),
('tenant.documents.confidential','TENANT','tenant','documents','confidential','documents • confidential',true,now()),
('tenant.documents.verify','TENANT','tenant','documents','verify','documents • verify',true,now());
INSERT INTO tenant_role_permissions (tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT r.tenant_id,r.id,p.code,'TENANT',now() FROM tenant_roles r CROSS JOIN permissions p
WHERE r.is_system AND r.code IN ('TENANT_ADMIN','HR_ADMIN') AND p.code IN ('tenant.employees.read','tenant.employees.manage','tenant.employees.export','tenant.employees.private','tenant.employees.lifecycle','tenant.employees.separate','tenant.documents.read','tenant.documents.manage','tenant.documents.configure','tenant.documents.confidential','tenant.documents.verify');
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
ALTER TABLE employees
  ADD CHECK (manager_id IS DISTINCT FROM id),
  ADD CHECK (status IN ('Upcoming','Active','Notice Period','Separated','Inactive')),
  ADD CHECK (heads_department_id IS NULL OR
    (heads_department_id IS NOT DISTINCT FROM department_id AND status IN ('Active','Notice Period')));
CREATE INDEX employees_branch_idx ON employees(tenant_id,branch_id);
CREATE INDEX employees_manager_idx ON employees(tenant_id,manager_id);
CREATE INDEX documents_employee_idx ON documents(tenant_id,employee_id);
CREATE INDEX employment_events_employee_idx ON employment_events(tenant_id,employee_id);

CREATE FUNCTION humora_app.protect_employee_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN RAISE EXCEPTION 'Immutable employee code'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER employee_code BEFORE UPDATE OF code ON employees
FOR EACH ROW EXECUTE FUNCTION humora_app.protect_employee_code();
COMMIT;
