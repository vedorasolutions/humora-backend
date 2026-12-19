BEGIN;
CREATE TABLE payroll_periods(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id), month text NOT NULL CHECK(month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), required_codes text[] NOT NULL, statutory_review text NOT NULL CHECK(statutory_review IN ('NONE_APPLICABLE','REQUIRED')), reason text NOT NULL,created_by text NOT NULL, UNIQUE(tenant_id,month),UNIQUE(tenant_id,id));
CREATE TABLE payroll_adjustments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,period_id uuid NOT NULL, employee_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('EARNING','DEDUCTION','OT_RATE')), amount numeric(30,6) NOT NULL CHECK(amount>0), reason text NOT NULL,created_by text NOT NULL, reviewed_by text, status text NOT NULL DEFAULT 'PENDING', CHECK((status='PENDING' AND reviewed_by IS NULL) OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_by<>created_by)), FOREIGN KEY(tenant_id,period_id) REFERENCES payroll_periods(tenant_id,id), FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id));
CREATE INDEX payroll_adjustment_employee ON payroll_adjustments(tenant_id,period_id,employee_id);
CREATE TABLE payroll_drafts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,period_id uuid NOT NULL,employee_id uuid NOT NULL,snapshot_id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),data jsonb NOT NULL,digest text NOT NULL,created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),CONSTRAINT payroll_draft_revision UNIQUE(tenant_id,period_id,employee_id,revision),FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id),FOREIGN KEY(tenant_id,period_id) REFERENCES payroll_periods(tenant_id,id),FOREIGN KEY(tenant_id,snapshot_id) REFERENCES attendance_snapshots(tenant_id,id));
CREATE TABLE payroll_stat_rules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, period_id uuid NOT NULL, employee_id uuid NOT NULL, formula_id uuid NOT NULL, category text NOT NULL CHECK(category IN ('EMPLOYEE_DEDUCTION','EMPLOYER_CONTRIBUTION')),bindings jsonb NOT NULL,evidence text NOT NULL,created_by text NOT NULL,verified_by text CHECK(verified_by<>created_by),CONSTRAINT payroll_employee_stat_rule UNIQUE(tenant_id,period_id,employee_id,formula_id),FOREIGN KEY(tenant_id,period_id) REFERENCES payroll_periods(tenant_id,id),FOREIGN KEY(tenant_id,employee_id) REFERENCES employees(tenant_id,id),FOREIGN KEY(tenant_id,formula_id) REFERENCES formula_versions(tenant_id,id));
GRANT UPDATE(verified_by) ON payroll_stat_rules TO humora_runtime;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['payroll_periods','payroll_adjustments','payroll_drafts','payroll_stat_rules'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_scope ON %I TO humora_runtime USING(tenant_id=humora_app.current_tenant_id()) WITH CHECK(tenant_id=humora_app.current_tenant_id())',t);
 EXECUTE format('GRANT SELECT,INSERT ON %I TO humora_runtime',t);
END LOOP; END $$;
GRANT UPDATE(status,reviewed_by) ON payroll_adjustments TO humora_runtime;
INSERT INTO permissions(code,scope,module,resource,action,description,sensitive,created_at) SELECT 'tenant.payroll.'||a,'TENANT','tenant','payroll',a,'Draft payroll '||a,true,now() FROM unnest(ARRAY['read','configure','process','adjust','review_adjustment','verify_statutory']) a;
INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at) SELECT tenant_id,tenant_roles.id,p.code,'TENANT',now() FROM tenant_roles CROSS JOIN permissions p WHERE is_system AND tenant_roles.code='TENANT_ADMIN' AND p.code LIKE 'tenant.payroll.%';
CREATE FUNCTION humora_app.guard_payroll_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='payroll_adjustments' THEN
  IF (TG_OP='INSERT' AND NEW.status<>'PENDING') OR (TG_OP='UPDATE' AND (OLD.status<>'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED'))) THEN RAISE EXCEPTION 'Invalid adjustment transition'; END IF;
 ELSE
  IF (TG_OP='INSERT' AND NEW.verified_by IS NOT NULL) OR (TG_OP='UPDATE' AND (OLD.verified_by IS NOT NULL OR NEW.verified_by IS NULL)) THEN RAISE EXCEPTION 'Invalid statutory verification transition'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_adjustment_guard BEFORE INSERT OR UPDATE ON payroll_adjustments FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_decision();
CREATE TRIGGER payroll_stat_rule_guard BEFORE INSERT OR UPDATE ON payroll_stat_rules FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_decision();
CREATE FUNCTION humora_app.guard_payroll_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,6));
 IF NOT EXISTS(SELECT 1 FROM attendance_snapshots s JOIN attendance_month_reviews r ON r.id=s.review_id AND r.tenant_id=s.tenant_id JOIN payroll_periods p ON p.id=NEW.period_id AND p.tenant_id=NEW.tenant_id WHERE s.id=NEW.snapshot_id AND s.tenant_id=NEW.tenant_id AND s.employee_id=NEW.employee_id AND to_char(s.month_start,'YYYY-MM')=p.month AND r.status='LOCKED') THEN RAISE EXCEPTION 'Locked attendance snapshot required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER payroll_draft_guard BEFORE INSERT ON payroll_drafts FOR EACH ROW EXECUTE FUNCTION humora_app.guard_payroll_draft();
COMMIT;
