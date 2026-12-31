ALTER TABLE attendance_policies
 ADD COLUMN policy_number text,
 ADD COLUMN approval_status text NOT NULL DEFAULT 'APPROVED',
 ADD COLUMN approved_by text,
 ADD COLUMN approved_at timestamptz;
ALTER TABLE attendance_policies ALTER COLUMN approval_status SET DEFAULT 'PENDING';
ALTER TABLE attendance_policies ADD CHECK (approval_status IN ('PENDING','APPROVED','REJECTED'));
GRANT UPDATE(approval_status,approved_by,approved_at) ON attendance_policies TO humora_runtime;
CREATE FUNCTION humora_app.guard_attendance_policy_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'INSERT' THEN
  IF NEW.approval_status <> 'PENDING' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
   RAISE EXCEPTION 'Policy must begin pending';
  END IF;
 ELSE
  IF OLD.approval_status <> 'PENDING' OR NEW.approval_status NOT IN ('APPROVED','REJECTED')
     OR NEW.approved_by IS NULL OR NEW.approved_by = NEW.created_by OR NEW.approved_at IS NULL THEN
   RAISE EXCEPTION 'Independent policy decision required';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER attendance_policy_approval_guard BEFORE INSERT OR UPDATE ON attendance_policies
 FOR EACH ROW EXECUTE FUNCTION humora_app.guard_attendance_policy_approval();
