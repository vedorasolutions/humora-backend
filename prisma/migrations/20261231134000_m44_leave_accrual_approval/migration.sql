CREATE TABLE leave_accrual_request (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 "employeeId" uuid NOT NULL, "policyId" uuid NOT NULL, "typeId" uuid NOT NULL, cycle date NOT NULL,
 "sourceKey" text NOT NULL, amount numeric(10,4) NOT NULL CHECK(amount <> 0),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
 stages jsonb NOT NULL CHECK(jsonb_typeof(stages)='array' AND jsonb_array_length(stages)>0),
 "stageIndex" integer NOT NULL DEFAULT 0 CHECK("stageIndex">=0 AND "stageIndex"<jsonb_array_length(stages)),
 status text NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Rejected','Superseded')),
 actor text NOT NULL, "createdBy" text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,"employeeId") REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,"policyId") REFERENCES leave_policy(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,"typeId") REFERENCES leave_type(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,"sourceKey")
);
CREATE INDEX leave_accrual_request_lookup ON leave_accrual_request(tenant_id,"employeeId",cycle);
CREATE TABLE leave_accrual_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 "requestId" uuid NOT NULL, stage integer NOT NULL CHECK(stage>=0),
 action text NOT NULL CHECK(action IN ('Approve','Reject')), actor text NOT NULL, reason text NOT NULL,
 created timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,"requestId") REFERENCES leave_accrual_request(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,"requestId",stage)
);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['leave_accrual_request','leave_accrual_event'] LOOP
  EXECUTE format('GRANT SELECT, INSERT ON %I TO humora_runtime',t);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id())',t);
 END LOOP;
END $$;
GRANT UPDATE(status,"stageIndex") ON leave_accrual_request TO humora_runtime;
