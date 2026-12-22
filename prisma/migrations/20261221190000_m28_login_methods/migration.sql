ALTER TABLE public.users ADD COLUMN login_mobile text;
ALTER TABLE public.users ADD CONSTRAINT users_login_mobile_format
  CHECK (login_mobile IS NULL OR login_mobile ~ '^[0-9]{7,22}$');
CREATE UNIQUE INDEX users_login_mobile_key ON public.users (login_mobile);

GRANT SELECT (membership_id, profile) ON public.employees TO humora_auth_bootstrap;

CREATE FUNCTION humora_app.resolve_company_login_email(p_mobile text, p_tenant_slug text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  WITH matches AS (
    SELECT DISTINCT account.email::text AS email
    FROM public.users AS account
    JOIN public.tenant_memberships AS membership ON membership.user_id = account.id
    JOIN public.tenants AS tenant ON tenant.id = membership.tenant_id
    LEFT JOIN public.employees AS employee
      ON employee.tenant_id = membership.tenant_id AND employee.membership_id = membership.id
    WHERE p_mobile ~ '^[0-9]{7,22}$'
      AND tenant.status = 'ACTIVE'
      AND membership.status IN ('ACTIVE', 'INVITED')
      AND (p_tenant_slug IS NULL OR tenant.slug = p_tenant_slug::citext)
      AND (account.login_mobile = p_mobile OR
           regexp_replace(employee.profile->>'mobile', '[^0-9]', '', 'g') = p_mobile)
      AND NOT EXISTS (SELECT 1 FROM public.system_administrators AS administrator
                      WHERE administrator.user_id = account.id)
  )
  SELECT CASE WHEN count(*) = 1 THEN min(email) END FROM matches
$function$;
ALTER FUNCTION humora_app.resolve_company_login_email(text, text) OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_company_login_email(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_company_login_email(text, text) TO humora_auth_runtime;

-- Existing platform sessions were authenticated through OTP. Require password sign-in again.
DELETE FROM public.sessions WHERE scope = 'PLATFORM';
