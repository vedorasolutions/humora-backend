ALTER TABLE "leave_conversion"
ADD COLUMN "application_id" UUID;

ALTER TABLE "leave_conversion"
ADD CONSTRAINT "leave_conversion_tenant_id_application_id_fkey"
FOREIGN KEY ("tenant_id", "application_id")
REFERENCES "leave_application" ("tenant_id", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "leave_conversion_tenant_id_application_id_idx"
ON "leave_conversion" ("tenant_id", "application_id");
