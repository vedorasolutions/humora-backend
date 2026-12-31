CREATE TABLE shift_groups (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL, name text NOT NULL, version integer NOT NULL CHECK(version>0), effective_from date NOT NULL,
 description text NOT NULL, active boolean NOT NULL, branch_ids uuid[] NOT NULL CHECK(cardinality(branch_ids)>0),
 default_shift_id uuid NOT NULL,
 approval_status text NOT NULL DEFAULT 'PENDING' CHECK(approval_status IN ('PENDING','APPROVED','REJECTED')),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), approved_by text, approved_at timestamptz,
 FOREIGN KEY(tenant_id,default_shift_id) REFERENCES shifts(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,code,effective_from)
);
CREATE TABLE shift_group_mappings (
 tenant_id uuid NOT NULL, group_id uuid NOT NULL, shift_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,group_id,shift_id),
 FOREIGN KEY(tenant_id,group_id) REFERENCES shift_groups(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,shift_id) REFERENCES shifts(tenant_id,id) ON DELETE RESTRICT
);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['shift_groups','shift_group_mappings'] LOOP
  EXECUTE format('GRANT SELECT, INSERT ON %I TO humora_runtime',t);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id())',t);
 END LOOP;
END $$;
GRANT UPDATE(approval_status,approved_by,approved_at) ON shift_groups TO humora_runtime;
CREATE TRIGGER shift_group_approval_guard BEFORE INSERT OR UPDATE ON shift_groups
 FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_policy_approval();
ALTER TABLE attendance_policies ADD COLUMN shift_group_id uuid,
 ADD FOREIGN KEY(tenant_id,shift_group_id) REFERENCES shift_groups(tenant_id,id) ON DELETE RESTRICT;
