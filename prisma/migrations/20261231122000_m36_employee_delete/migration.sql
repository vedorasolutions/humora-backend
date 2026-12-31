-- Employee Master deletion removes employment events and the employee in one
-- tenant-scoped transaction. Existing row-level policies scope both tables.
GRANT DELETE ON public.employment_events, public.employees TO humora_runtime;
