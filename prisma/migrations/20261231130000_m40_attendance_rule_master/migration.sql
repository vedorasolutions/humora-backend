CREATE TABLE attendance_rule_masters (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 code text NOT NULL, name text NOT NULL, version integer NOT NULL CHECK(version > 0),
 effective_from date NOT NULL, config jsonb NOT NULL CHECK(jsonb_typeof(config)='object'),
 approval_status text NOT NULL DEFAULT 'PENDING' CHECK(approval_status IN ('PENDING','APPROVED','REJECTED')),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 approved_by text, approved_at timestamptz,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code,version), UNIQUE(tenant_id,code,effective_from)
);
ALTER TABLE attendance_rule_masters ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_rule_masters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON attendance_rule_masters FOR ALL TO humora_runtime
 USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id());
GRANT SELECT, INSERT ON attendance_rule_masters TO humora_runtime;
GRANT UPDATE(approval_status,approved_by,approved_at) ON attendance_rule_masters TO humora_runtime;
CREATE TRIGGER attendance_rule_approval_guard BEFORE INSERT OR UPDATE ON attendance_rule_masters
 FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_policy_approval();
ALTER TABLE attendance_policies ADD COLUMN rule_id uuid,
 ADD FOREIGN KEY (tenant_id,rule_id) REFERENCES attendance_rule_masters(tenant_id,id) ON DELETE RESTRICT;
