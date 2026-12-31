ALTER TABLE leave_entry ADD COLUMN accrual_evidence jsonb;
ALTER TABLE leave_entry ADD CHECK (
 (kind = 'Accrual' AND accrual_evidence IS NOT NULL AND jsonb_typeof(accrual_evidence) = 'object')
 OR (kind <> 'Accrual' AND accrual_evidence IS NULL)
);
