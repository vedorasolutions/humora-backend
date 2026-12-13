BEGIN;
ALTER TABLE tenant_profiles
  ADD COLUMN contact_email VARCHAR(320),
  ADD COLUMN contact_number VARCHAR(32),
  ADD COLUMN address VARCHAR(500),
  ADD COLUMN website VARCHAR(300);
GRANT UPDATE (name, updated_at) ON tenants TO humora_runtime;
ALTER TABLE branches ADD COLUMN address VARCHAR(500);
CREATE UNIQUE INDEX branches_normalized_name_key ON branches
  (tenant_id, lower(regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g')));

CREATE TABLE departments (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name CITEXT NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 160),
  code VARCHAR(64) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  active BOOLEAN NOT NULL DEFAULT true,
  description VARCHAR(500),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, code)
);

CREATE TABLE designations (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name CITEXT NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 160),
  code VARCHAR(64) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  active BOOLEAN NOT NULL DEFAULT true,
  description VARCHAR(500),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, code)
);

CREATE TABLE grades (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name CITEXT NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 160),
  code VARCHAR(64) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  active BOOLEAN NOT NULL DEFAULT true,
  description VARCHAR(500),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, code)
);

CREATE TABLE employment_types (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name CITEXT NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 160),
  code VARCHAR(64) CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  active BOOLEAN NOT NULL DEFAULT true,
  description VARCHAR(500),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, code)
);

CREATE TABLE banks (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name CITEXT NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 160),
  code VARCHAR(64) CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, code)
);

CREATE TABLE shifts (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name CITEXT NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 160),
  code VARCHAR(64) NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  active BOOLEAN NOT NULL DEFAULT true,
  description VARCHAR(500),
  start_time VARCHAR(5) NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time VARCHAR(5) NOT NULL CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CHECK (start_time <> end_time),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, code)
);

CREATE TABLE holidays (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  name VARCHAR(160) NOT NULL,
  date DATE NOT NULL,
  description VARCHAR(500),
  all_branches BOOLEAN NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE INDEX holidays_tenant_id_date_idx ON holidays(tenant_id, date);

CREATE TABLE holiday_branches (
  tenant_id UUID NOT NULL,
  holiday_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, holiday_id, branch_id),
  FOREIGN KEY (tenant_id, holiday_id) REFERENCES holidays(tenant_id,id) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX holiday_branches_tenant_id_branch_id_idx ON holiday_branches(tenant_id,branch_id);

CREATE TABLE weekly_offs (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  branch_id UUID,
  days INTEGER[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 6 AND days <@ ARRAY[1,2,3,4,5,6,7]),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE (tenant_id, branch_id)
);
CREATE UNIQUE INDEX weekly_offs_company_default_key ON weekly_offs(tenant_id) WHERE branch_id IS NULL;

DO $$
DECLARE
  relation TEXT;
BEGIN
  FOREACH relation IN ARRAY ARRAY['departments','designations','grades','employment_types','banks','shifts',
                                  'holidays','holiday_branches','weekly_offs']
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO humora_runtime', relation);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime
      USING (tenant_id = humora_app.current_tenant_id())
      WITH CHECK (tenant_id = humora_app.current_tenant_id())', relation);
  END LOOP;
END $$;

INSERT INTO permissions (code,scope,module,resource,action,description,sensitive,created_at)
VALUES ('tenant.organization.manage','TENANT','tenant','organization','manage',
        'Manage company profile, tenant-wide masters and calendars',true,statement_timestamp());

-- Future built-in Tenant Admin roles already receive every tenant permission.
INSERT INTO tenant_role_permissions (tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT tenant_id, id, 'tenant.organization.manage', 'TENANT', statement_timestamp()
FROM tenant_roles WHERE is_system AND code = 'TENANT_ADMIN';
COMMIT;
