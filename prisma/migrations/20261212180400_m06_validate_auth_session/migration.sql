CREATE OR REPLACE FUNCTION humora_app.is_auth_session_valid(
  p_tenant_id uuid,
  p_membership_id text,
  p_user_id text,
  p_auth_version integer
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
    JOIN public.tenants AS tenant
      ON tenant.id = membership.tenant_id
    WHERE membership.tenant_id = p_tenant_id
      AND membership.id = p_membership_id
      AND membership.user_id = p_user_id
      AND membership.status = 'ACTIVE'
      AND membership.auth_version = p_auth_version
      AND tenant.status = 'ACTIVE'
  )
$function$;

ALTER FUNCTION humora_app.is_auth_session_valid(uuid, text, text, integer)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.is_auth_session_valid(uuid, text, text, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.is_auth_session_valid(uuid, text, text, integer)
  TO humora_auth_runtime;
