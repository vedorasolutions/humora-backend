BEGIN;
CREATE TABLE attendance_policies (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL, name text NOT NULL, version integer NOT NULL CHECK(version>0),
 effective_from date NOT NULL, config jsonb NOT NULL CHECK(jsonb_typeof(config)='object'), formulas jsonb NOT NULL CHECK(jsonb_typeof(formulas)='object'),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,code,effective_from)
);
CREATE TABLE attendance_assignments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, policy_id uuid NOT NULL, shift_id uuid NOT NULL, branch_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
 effective_from date NOT NULL, shift_snapshot jsonb NOT NULL CHECK(jsonb_typeof(shift_snapshot)='object'), created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,policy_id) REFERENCES attendance_policies(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,shift_id) REFERENCES shifts(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,employee_id,id), UNIQUE(tenant_id,employee_id,version), UNIQUE(tenant_id,employee_id,effective_from)
);
CREATE TABLE attendance_punches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, assignment_id uuid NOT NULL, work_date date NOT NULL, occurred_at timestamptz NOT NULL,
 direction text NOT NULL CHECK(direction IN ('IN','OUT')), source text NOT NULL CHECK(source IN ('MANUAL','IMPORT')),
 reason text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,employee_id,assignment_id) REFERENCES attendance_assignments(tenant_id,employee_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,employee_id,occurred_at)
);
CREATE INDEX attendance_punch_lookup ON attendance_punches(tenant_id,employee_id,work_date);
CREATE TABLE attendance_corrections (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, work_date date NOT NULL, punches jsonb NOT NULL CHECK(jsonb_typeof(punches)='array' AND jsonb_array_length(punches)<=100), explicit_absent boolean NOT NULL,
 CHECK ((explicit_absent AND jsonb_array_length(punches)=0) OR (NOT explicit_absent AND jsonb_array_length(punches)>0)),
 reason text NOT NULL, status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), reviewed_by text, reviewed_at timestamptz, review_reason text,
 FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,employee_id,work_date,id)
);
CREATE INDEX attendance_correction_lookup ON attendance_corrections(tenant_id,employee_id,work_date,status);
CREATE UNIQUE INDEX attendance_pending_correction ON attendance_corrections(tenant_id,employee_id,work_date) WHERE status='PENDING';
CREATE TABLE attendance_daily (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 employee_id uuid NOT NULL, assignment_id uuid NOT NULL, correction_id uuid, work_date date NOT NULL,
 revision integer NOT NULL CHECK(revision>0), status text NOT NULL CHECK(status IN ('PENDING','PRESENT','HALF_DAY','ABSENT','LEAVE','HOLIDAY','WEEKLY_OFF')),
 result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'), trace jsonb NOT NULL CHECK(jsonb_typeof(trace)='object'), created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,employee_id,assignment_id) REFERENCES attendance_assignments(tenant_id,employee_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,employee_id,work_date,correction_id) REFERENCES attendance_corrections(tenant_id,employee_id,work_date,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,employee_id,work_date,revision)
);
CREATE INDEX attendance_daily_lookup ON attendance_daily(tenant_id,work_date,employee_id);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['attendance_policies','attendance_assignments','attendance_punches','attendance_corrections','attendance_daily'] LOOP
  EXECUTE format('GRANT SELECT, INSERT ON %I TO humora_runtime',t);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id())',t);
 END LOOP;
END $$;
GRANT UPDATE(status,reviewed_by,reviewed_at,review_reason) ON attendance_corrections TO humora_runtime;
CREATE FUNCTION humora_app.guard_attendance_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'PENDING' OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL THEN RAISE EXCEPTION 'Correction must begin pending'; END IF;
 ELSE
  IF OLD.status<>'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.reviewed_by IS NULL OR NEW.reviewed_by=NEW.created_by OR NEW.reviewed_at IS NULL THEN RAISE EXCEPTION 'Independent correction decision required'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER attendance_correction_guard BEFORE INSERT OR UPDATE ON attendance_corrections FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_correction();
INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at)
SELECT 'tenant.attendance.'||action,'TENANT','tenant','attendance',action,'Attendance management '||action,true,now()
FROM unnest(ARRAY['read','manage','regularize','approve']) action;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT tenant_id,id,'tenant.attendance.'||action,'TENANT',now()
FROM tenant_roles CROSS JOIN unnest(ARRAY['read','manage','regularize','approve']) action
WHERE is_system AND code='TENANT_ADMIN';
COMMIT;
