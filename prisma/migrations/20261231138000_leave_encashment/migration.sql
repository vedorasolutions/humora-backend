CREATE TABLE "leave_encashment_request" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "policyId" UUID NOT NULL,
  "typeId" UUID NOT NULL,
  "cycle" DATE NOT NULL,
  "days" DECIMAL(10,4) NOT NULL,
  "formulaVersionId" UUID NOT NULL,
  "dailyRate" DECIMAL(14,4),
  "payoutAmount" DECIMAL(14,2),
  "stages" JSONB NOT NULL,
  "stageIndex" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'Pending',
  "reason" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "created" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "leave_encashment_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "leave_encashment_request_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "leave_encashment_request_tenant_id_employeeId_fkey" FOREIGN KEY ("tenant_id", "employeeId") REFERENCES "employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "leave_encashment_request_tenant_id_policyId_fkey" FOREIGN KEY ("tenant_id", "policyId") REFERENCES "leave_policy"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "leave_encashment_request_tenant_id_typeId_fkey" FOREIGN KEY ("tenant_id", "typeId") REFERENCES "leave_type"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "leave_encashment_request_tenant_id_id_key" ON "leave_encashment_request"("tenant_id", "id");
CREATE UNIQUE INDEX "leave_encashment_request_tenant_id_id_employeeId_key" ON "leave_encashment_request"("tenant_id", "id", "employeeId");
CREATE INDEX "leave_encashment_request_tenant_id_employeeId_cycle_idx" ON "leave_encashment_request"("tenant_id", "employeeId", "cycle");

CREATE TABLE "leave_encashment_event" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "stage" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "created" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "leave_encashment_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "leave_encashment_event_tenant_id_requestId_fkey" FOREIGN KEY ("tenant_id", "requestId") REFERENCES "leave_encashment_request"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "leave_encashment_event_tenant_id_requestId_stage_key" ON "leave_encashment_event"("tenant_id", "requestId", "stage");

ALTER TABLE "leave_entry" ADD COLUMN "encashmentId" UUID;
ALTER TABLE "leave_entry"
  ADD CONSTRAINT "leave_entry_tenant_id_encashmentId_employeeId_fkey"
  FOREIGN KEY ("tenant_id", "encashmentId", "employeeId")
  REFERENCES "leave_encashment_request"("tenant_id", "id", "employeeId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "leave_entry_tenant_id_encashmentId_kind_key"
  ON "leave_entry"("tenant_id", "encashmentId", "kind");

INSERT INTO "formula_templates" VALUES (
  'LEV-ENCASH-001', 'Leave encashment payout', false,
  '{"kind":"formula","expression":"LEAVE_DAYS * DAILY_RATE","variables":{"LEAVE_DAYS":"decimal","DAILY_RATE":"decimal"},"parameters":{},"dependencies":{},"precision":2,"minimum":"0","tests":[{"inputs":{"LEAVE_DAYS":"3","DAILY_RATE":"1250"},"expected":"3750.00"}]}'::jsonb
);
