CREATE OR REPLACE FUNCTION humora_app.has_tenant_membership(
  p_user_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_memberships AS membership
    WHERE membership.user_id = p_user_id
  )
$function$;

ALTER FUNCTION humora_app.has_tenant_membership(text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.has_tenant_membership(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.has_tenant_membership(text)
  TO humora_auth_runtime;
