BEGIN;
CREATE TABLE payroll_output_contexts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, finalized_id uuid NOT NULL,
 employee_code text NOT NULL, employee_name text NOT NULL, branch_name text NOT NULL, bank_name text, bank_ciphertext text, masked_account text,
 source text NOT NULL CHECK(source IN ('FINALIZATION','LEGACY_CAPTURE')), created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,finalized_id), FOREIGN KEY(tenant_id,finalized_id) REFERENCES finalized_payroll(tenant_id,id) ON DELETE RESTRICT
);
CREATE TABLE payslip_branding(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT, version int NOT NULL CHECK(version>0),
 company_name text NOT NULL, subtitle text NOT NULL, address text NOT NULL, accent text NOT NULL CHECK(accent ~ '^#[0-9A-Fa-f]{6}$'), footer text NOT NULL, logo_id uuid,
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id), UNIQUE(tenant_id,version)
);
CREATE TABLE payslips(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, finalized_id uuid NOT NULL, branding_id uuid NOT NULL,
 version int NOT NULL CHECK(version>0), status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','REVIEWED','REJECTED','PUBLISHED')),
 file_id uuid NOT NULL, filename text NOT NULL, size int NOT NULL CHECK(size>0), file_digest text NOT NULL CHECK(file_digest ~ '^[a-f0-9]{64}$'), payroll_digest text NOT NULL,
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), reviewed_by text, reviewed_at timestamptz, review_reason text, published_by text, published_at timestamptz,
 UNIQUE(tenant_id,finalized_id,version), UNIQUE(tenant_id,file_id),
 FOREIGN KEY(tenant_id,finalized_id) REFERENCES finalized_payroll(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,branding_id) REFERENCES payslip_branding(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX payslip_active_version ON payslips(tenant_id,finalized_id) WHERE status IN ('DRAFT','REVIEWED','PUBLISHED');
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['payroll_output_contexts','payslip_branding','payslips'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_scope ON %I TO humora_runtime USING(tenant_id=humora_app.current_tenant_id()) WITH CHECK(tenant_id=humora_app.current_tenant_id())',t);
  EXECUTE format('GRANT SELECT,INSERT ON %I TO humora_runtime',t);
 END LOOP;
END $$;
GRANT UPDATE(status,reviewed_by,reviewed_at,review_reason,published_by,published_at) ON payslips TO humora_runtime;
CREATE FUNCTION humora_app.guard_payslip() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'DRAFT' OR NEW.reviewed_by IS NOT NULL OR NEW.published_by IS NOT NULL OR NOT EXISTS(SELECT 1 FROM finalized_payroll f WHERE f.tenant_id=NEW.tenant_id AND f.id=NEW.finalized_id AND f.digest=NEW.payroll_digest) THEN RAISE EXCEPTION 'Payslip must reference finalized payroll'; END IF;
 ELSIF NOT (((OLD.status='DRAFT' AND NEW.status IN ('REVIEWED','REJECTED') OR OLD.status='REVIEWED' AND NEW.status='REJECTED') AND NEW.reviewed_by IS NOT NULL AND NEW.reviewed_by<>NEW.created_by AND NEW.reviewed_at IS NOT NULL)
 OR (OLD.status='REVIEWED' AND NEW.status='PUBLISHED' AND NEW.published_by IS NOT NULL AND NEW.published_by<>NEW.created_by AND NEW.published_at IS NOT NULL AND NEW.reviewed_by=OLD.reviewed_by AND NEW.reviewed_at=OLD.reviewed_at AND NOT EXISTS(SELECT 1 FROM payroll_reversals r WHERE r.tenant_id=NEW.tenant_id AND r.finalized_id=NEW.finalized_id AND r.status IN ('PENDING','APPROVED')))) THEN RAISE EXCEPTION 'Invalid payslip transition'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payslip_transition BEFORE INSERT OR UPDATE ON payslips FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payslip();
INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at)
SELECT 'tenant.payroll.'||a,'TENANT','tenant','payroll',a,'Payroll output '||a,true,now() FROM unnest(ARRAY['reports','bank_export','payslip_manage','payslip_review','payslip_publish']) a;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at)
SELECT tenant_id,tenant_roles.id,p.code,'TENANT',now() FROM tenant_roles CROSS JOIN permissions p WHERE is_system AND tenant_roles.code='TENANT_ADMIN' AND p.code IN ('tenant.payroll.reports','tenant.payroll.bank_export','tenant.payroll.payslip_manage','tenant.payroll.payslip_review','tenant.payroll.payslip_publish');
COMMIT;
