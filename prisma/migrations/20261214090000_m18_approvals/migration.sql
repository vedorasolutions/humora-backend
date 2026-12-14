BEGIN;
CREATE TABLE leave_workflow (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 name citext NOT NULL, description text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('Application','Cancellation')),
 active boolean NOT NULL, "isDefault" boolean NOT NULL CHECK(active OR NOT "isDefault"),
 stages jsonb NOT NULL CHECK(jsonb_typeof(stages)='array' AND jsonb_array_length(stages) BETWEEN 1 AND 5),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,name)
);
CREATE UNIQUE INDEX leave_default ON leave_workflow(tenant_id,kind) WHERE "isDefault";
ALTER TABLE leave_workflow ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave_workflow FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON leave_workflow FOR ALL TO humora_runtime
 USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON leave_workflow TO humora_runtime;
REVOKE DELETE,TRUNCATE ON leave_workflow FROM humora_runtime;
ALTER TABLE leave_event ADD COLUMN flow jsonb, ADD COLUMN revision integer,
 ADD COLUMN "workflowId" uuid,
 ADD FOREIGN KEY(tenant_id,"workflowId") REFERENCES leave_workflow(tenant_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD UNIQUE(tenant_id,"applicationId",revision);
COMMIT;
