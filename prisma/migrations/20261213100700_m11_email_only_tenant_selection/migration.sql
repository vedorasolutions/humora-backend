ALTER TABLE public.sessions
  DROP CONSTRAINT sessions_scope_consistency;

ALTER TABLE public.sessions
  ADD CONSTRAINT sessions_scope_consistency CHECK (
    (scope = 'TENANT' AND tenant_id IS NOT NULL AND membership_id IS NOT NULL)
    OR (scope = 'PLATFORM' AND tenant_id IS NULL AND membership_id IS NULL)
    OR (
      scope = 'TENANT_SELECTION'
      AND tenant_id IS NULL
      AND membership_id IS NULL
    )
  );

CREATE OR REPLACE FUNCTION humora_app.resolve_tenant_login_options(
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
  ORDER BY tenant.name, tenant.id
$function$;

ALTER FUNCTION humora_app.resolve_tenant_login_options(text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_tenant_login_options(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_tenant_login_options(text)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.bind_tenant_selection_session(
  p_session_id text,
  p_user_id text,
  p_tenant_id uuid
)
RETURNS TABLE (
  tenant_id uuid,
  membership_id text,
  auth_version integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  selection_session public.sessions%ROWTYPE;
  selected_tenant_id uuid;
  selected_membership_id text;
  selected_auth_version integer;
BEGIN
  SELECT *
  INTO selection_session
  FROM public.sessions AS session
  WHERE session.id = p_session_id
    AND session.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND
    OR selection_session.scope <> 'TENANT_SELECTION'
    OR selection_session.tenant_id IS NOT NULL
    OR selection_session.membership_id IS NOT NULL
    OR selection_session.expires_at <= statement_timestamp()
    OR selection_session.absolute_expires_at <= statement_timestamp()
  THEN
    RAISE EXCEPTION 'Invalid tenant selection session.'
      USING ERRCODE = '42501';
  END IF;

  SELECT membership.tenant_id, membership.id, membership.auth_version
  INTO selected_tenant_id, selected_membership_id, selected_auth_version
  FROM public.tenant_memberships AS membership
  JOIN public.tenants AS tenant
    ON tenant.id = membership.tenant_id
  WHERE membership.tenant_id = p_tenant_id
    AND membership.user_id = p_user_id
    AND membership.status = 'ACTIVE'
    AND tenant.status = 'ACTIVE';

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.sessions AS session
  SET scope = 'TENANT',
      tenant_id = selected_tenant_id,
      membership_id = selected_membership_id,
      auth_version = selected_auth_version,
      updated_at = statement_timestamp()
  WHERE session.id = p_session_id;

  RETURN QUERY
  SELECT selected_tenant_id, selected_membership_id, selected_auth_version;
END
$function$;

ALTER FUNCTION humora_app.bind_tenant_selection_session(text, text, uuid)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.bind_tenant_selection_session(text, text, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.bind_tenant_selection_session(text, text, uuid)
  TO humora_auth_runtime;
