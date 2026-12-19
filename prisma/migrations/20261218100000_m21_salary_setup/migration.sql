BEGIN;
ALTER TABLE formula_versions ADD UNIQUE (tenant_id,id);
CREATE TABLE salary_components (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL, name text NOT NULL, version integer NOT NULL CHECK(version > 0),
 category text NOT NULL CHECK(category IN ('EARNING','EMPLOYEE_DEDUCTION','EMPLOYER_CONTRIBUTION','OTHER_CTC')),
 proratable boolean NOT NULL,
 formula_version_id uuid NOT NULL,
 effective_from date NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (tenant_id,formula_version_id) REFERENCES formula_versions(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,code,effective_from)
);
CREATE TABLE payroll_policies (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL, name text NOT NULL, version integer NOT NULL CHECK(version > 0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 precision integer NOT NULL CHECK(precision BETWEEN 0 AND 6),
 salary_basis text NOT NULL CHECK(salary_basis IN ('CALENDAR','WORKING','FIXED')),
 fixed_days integer CHECK(fixed_days BETWEEN 1 AND 31),
 proration_mode text NOT NULL CHECK(proration_mode IN ('EARNINGS','LOP_DEDUCTION','NONE')),
 total_formulas jsonb NOT NULL,
 effective_from date NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((salary_basis='FIXED') = (fixed_days IS NOT NULL)),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,code,effective_from)
);
CREATE TABLE salary_structures (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL, name text NOT NULL, version integer NOT NULL CHECK(version > 0),
 policy_id uuid NOT NULL, effective_from date NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,policy_id) REFERENCES payroll_policies(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,code,effective_from)
);
CREATE TABLE salary_structure_lines (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 structure_id uuid NOT NULL, component_id uuid NOT NULL, bindings jsonb NOT NULL,
 FOREIGN KEY(tenant_id,structure_id) REFERENCES salary_structures(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,component_id) REFERENCES salary_components(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,structure_id,component_id)
);
CREATE TABLE salary_assignments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, structure_id uuid NOT NULL, previous_id uuid,
 version integer NOT NULL CHECK(version > 0), effective_from date NOT NULL,
 inputs jsonb NOT NULL, result jsonb NOT NULL, reason text NOT NULL,
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED')),
 created_by text NOT NULL, submitted_at timestamptz, reviewed_by text, reviewed_at timestamptz, review_reason text,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,structure_id) REFERENCES salary_structures(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,employee_id,version), UNIQUE(tenant_id,employee_id,id),
 FOREIGN KEY(tenant_id,employee_id,previous_id) REFERENCES salary_assignments(tenant_id,employee_id,id) ON DELETE RESTRICT
);
CREATE INDEX salary_assignment_lookup ON salary_assignments(tenant_id,employee_id,status,effective_from);
CREATE UNIQUE INDEX salary_approved_date ON salary_assignments(tenant_id,employee_id,effective_from) WHERE status='APPROVED';
CREATE UNIQUE INDEX salary_pending_employee ON salary_assignments(tenant_id,employee_id) WHERE status IN ('DRAFT','SUBMITTED');
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['salary_components','payroll_policies','salary_structures','salary_structure_lines','salary_assignments'] LOOP
  EXECUTE format('GRANT SELECT, INSERT ON %I TO humora_runtime',t);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id())',t);
 END LOOP;
END $$;
GRANT UPDATE(status,submitted_at,reviewed_by,reviewed_at,review_reason) ON salary_assignments TO humora_runtime;
CREATE FUNCTION humora_app.guard_salary_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'DRAFT' OR NEW.submitted_at IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Salary assignment must begin as draft';
  END IF;
 ELSE
  IF NOT ((OLD.status='DRAFT' AND NEW.status='SUBMITTED' AND NEW.submitted_at IS NOT NULL)
       OR (OLD.status IN ('DRAFT','SUBMITTED') AND NEW.status='REJECTED' AND NEW.reviewed_by IS NOT NULL AND NEW.reviewed_at IS NOT NULL)
       OR (OLD.status='SUBMITTED' AND NEW.status='APPROVED' AND NEW.reviewed_by IS NOT NULL AND NEW.reviewed_by<>NEW.created_by AND NEW.reviewed_at IS NOT NULL)) THEN
   RAISE EXCEPTION 'Invalid salary assignment transition';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER salary_assignment_guard BEFORE INSERT OR UPDATE ON salary_assignments FOR EACH ROW EXECUTE FUNCTION humora_app.guard_salary_assignment();
INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at)
SELECT 'tenant.salary.'||action,'TENANT','tenant','salary',action,'Salary setup '||action,true,now()
FROM unnest(ARRAY['read','manage','approve']) action;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT tenant_id,id,'tenant.salary.'||action,'TENANT',now()
FROM tenant_roles CROSS JOIN unnest(ARRAY['read','manage','approve']) action
WHERE is_system AND code='TENANT_ADMIN';
COMMIT;
