ALTER TABLE attendance_review_workflows
 ADD COLUMN policy_id uuid,
 ADD FOREIGN KEY (tenant_id,policy_id) REFERENCES attendance_policies(tenant_id,id) ON DELETE RESTRICT,
 ADD UNIQUE (tenant_id,policy_id);
ALTER TABLE attendance_review_workflows DROP CONSTRAINT attendance_review_workflows_tenant_id_effective_from_key;
CREATE UNIQUE INDEX attendance_review_workflows_legacy_effective_date ON attendance_review_workflows(tenant_id,effective_from) WHERE policy_id IS NULL;
