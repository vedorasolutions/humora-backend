CREATE TABLE public.company_payments (
  order_id text PRIMARY KEY,
  payment_id text NOT NULL UNIQUE,
  tenant_id uuid NOT NULL UNIQUE REFERENCES public.tenants(id),
  amount integer NOT NULL CHECK (amount > 0),
  plan text NOT NULL CHECK (plan IN ('STANDARD', 'PREMIUM')),
  billing_cycle text NOT NULL CHECK (billing_cycle IN ('MONTHLY', 'ANNUAL')),
  employee_count integer NOT NULL CHECK (employee_count > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT INSERT, SELECT ON public.company_payments TO humora_auth_runtime;
