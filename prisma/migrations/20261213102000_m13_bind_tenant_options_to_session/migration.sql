DROP FUNCTION humora_app.resolve_tenant_login_options(text);

CREATE OR REPLACE FUNCTION humora_app.has_active_tenant_membership(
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
    JOIN public.tenants AS tenant
      ON tenant.id = membership.tenant_id
    WHERE membership.user_id = p_user_id
      AND membership.status = 'ACTIVE'
      AND tenant.status = 'ACTIVE'
  )
$function$;

ALTER FUNCTION humora_app.has_active_tenant_membership(text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.has_active_tenant_membership(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.has_active_tenant_membership(text)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.resolve_tenant_sign_in_context(
  p_user_id text
)
RETURNS TABLE (
  membership_count integer,
  tenant_id uuid,
  tenant_slug text,
  tenant_name varchar(160),
  membership_id text,
  auth_version integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  WITH options AS MATERIALIZED (
    SELECT membership.tenant_id,
           tenant.slug::text AS tenant_slug,
           tenant.name AS tenant_name,
           membership.id AS membership_id,
           membership.auth_version
    FROM public.tenant_memberships AS membership
    JOIN public.tenants AS tenant
      ON tenant.id = membership.tenant_id
    WHERE membership.user_id = p_user_id
      AND membership.status = 'ACTIVE'
      AND tenant.status = 'ACTIVE'
  )
  SELECT count(*)::integer,
         CASE WHEN count(*) = 1 THEN (array_agg(option.tenant_id))[1] END,
         CASE WHEN count(*) = 1 THEN (array_agg(option.tenant_slug))[1] END,
         CASE WHEN count(*) = 1 THEN (array_agg(option.tenant_name))[1] END,
         CASE WHEN count(*) = 1 THEN (array_agg(option.membership_id))[1] END,
         CASE WHEN count(*) = 1 THEN (array_agg(option.auth_version))[1] END
  FROM options AS option
$function$;

ALTER FUNCTION humora_app.resolve_tenant_sign_in_context(text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_tenant_sign_in_context(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_tenant_sign_in_context(text)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.resolve_tenant_login_options(
  p_session_id text,
  p_user_id text
)
RETURNS TABLE (
  tenant_id uuid,
  tenant_slug text,
  tenant_name varchar(160),
  membership_id text,
  auth_version integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT membership.tenant_id,
         tenant.slug::text,
         tenant.name,
         membership.id,
         membership.auth_version
  FROM public.tenant_memberships AS membership
  JOIN public.tenants AS tenant
    ON tenant.id = membership.tenant_id
  WHERE membership.user_id = p_user_id
    AND membership.status = 'ACTIVE'
    AND tenant.status = 'ACTIVE'
    AND EXISTS (
      SELECT 1
      FROM public.sessions AS session
      WHERE session.id = p_session_id
        AND session.user_id = p_user_id
        AND session.scope = 'TENANT_SELECTION'
        AND session.tenant_id IS NULL
        AND session.membership_id IS NULL
        AND session.expires_at > statement_timestamp()
        AND session.absolute_expires_at > statement_timestamp()
    )
  ORDER BY tenant.name, tenant.id
$function$;

ALTER FUNCTION humora_app.resolve_tenant_login_options(text, text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_tenant_login_options(text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_tenant_login_options(text, text)
  TO humora_auth_runtime;
