CREATE TABLE leave_conversion (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 "employeeId" uuid NOT NULL, "policyId" uuid NOT NULL, "sourceTypeId" uuid NOT NULL, "targetTypeId" uuid NOT NULL,
 cycle date NOT NULL, "sourceAmount" numeric(10,4) NOT NULL CHECK("sourceAmount">0), "targetAmount" numeric(10,4) NOT NULL CHECK("targetAmount">0),
 stages jsonb NOT NULL CHECK(jsonb_typeof(stages)='array' AND jsonb_array_length(stages)>0),
 "stageIndex" integer NOT NULL DEFAULT 0 CHECK("stageIndex">=0 AND "stageIndex"<jsonb_array_length(stages)),
 status text NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Rejected','Withdrawn')),
 reason text NOT NULL, actor text NOT NULL, "createdBy" text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
 CHECK("sourceTypeId"<>"targetTypeId"),
 FOREIGN KEY(tenant_id,"employeeId") REFERENCES employees(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,"policyId") REFERENCES leave_policy(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,"sourceTypeId") REFERENCES leave_type(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,"targetTypeId") REFERENCES leave_type(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,id,"employeeId")
);
CREATE INDEX leave_conversion_employee_cycle ON leave_conversion(tenant_id,"employeeId",cycle);
CREATE TABLE leave_conversion_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 "conversionId" uuid NOT NULL, stage integer NOT NULL CHECK(stage >= 0),
 action text NOT NULL CHECK(action IN ('Approve','Reject','Withdraw')), actor text NOT NULL, reason text NOT NULL,
 created timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,"conversionId") REFERENCES leave_conversion(tenant_id,id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,"conversionId",stage)
);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['leave_conversion','leave_conversion_event'] LOOP
  EXECUTE format('GRANT SELECT, INSERT ON %I TO humora_runtime',t);
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I FOR ALL TO humora_runtime USING (tenant_id=humora_app.current_tenant_id()) WITH CHECK (tenant_id=humora_app.current_tenant_id())',t);
 END LOOP;
END $$;
GRANT UPDATE(status,"stageIndex") ON leave_conversion TO humora_runtime;
ALTER TABLE leave_entry ADD COLUMN "conversionId" uuid,
 ADD FOREIGN KEY(tenant_id,"conversionId","employeeId") REFERENCES leave_conversion(tenant_id,id,"employeeId") ON DELETE RESTRICT,
 ADD UNIQUE(tenant_id,"conversionId",kind);
ALTER TABLE leave_entry DROP CONSTRAINT leave_entry_check;
ALTER TABLE leave_entry ADD CONSTRAINT leave_entry_check CHECK (
 ("conversionId" IS NULL AND (
 (kind = 'Credit' AND period IS NOT NULL AND "applicationId" IS NULL AND amount > 0)
 OR (kind IN ('Adjustment','Accrual') AND period IS NULL AND "applicationId" IS NULL AND amount <> 0)
 OR (kind IN ('Reserve','Use') AND period IS NULL AND "applicationId" IS NOT NULL AND amount > 0)
 OR (kind IN ('Release','Restore') AND period IS NULL AND "applicationId" IS NOT NULL AND amount < 0)
 ))
 OR ("conversionId" IS NOT NULL AND period IS NULL AND "applicationId" IS NULL AND (
 (kind IN ('ConversionReserve','ConversionDebit','ConversionCredit') AND amount > 0)
 OR (kind = 'ConversionRelease' AND amount < 0)
 ))
);
