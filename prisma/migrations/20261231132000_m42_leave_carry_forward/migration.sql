ALTER TABLE leave_entry DROP CONSTRAINT leave_entry_check;
ALTER TABLE leave_entry ADD CONSTRAINT leave_entry_check CHECK (
 ("conversionId" IS NULL AND (
 (kind = 'Credit' AND period IS NOT NULL AND "applicationId" IS NULL AND amount > 0)
 OR (kind IN ('Adjustment','Accrual','CarryForward','Expiry') AND period IS NULL AND "applicationId" IS NULL AND amount <> 0)
 OR (kind IN ('Reserve','Use') AND period IS NULL AND "applicationId" IS NOT NULL AND amount > 0)
 OR (kind IN ('Release','Restore') AND period IS NULL AND "applicationId" IS NOT NULL AND amount < 0)
 ))
 OR ("conversionId" IS NOT NULL AND period IS NULL AND "applicationId" IS NULL AND (
 (kind IN ('ConversionReserve','ConversionDebit','ConversionCredit') AND amount > 0)
 OR (kind = 'ConversionRelease' AND amount < 0)
 ))
);
