GRANT SELECT (
  id,
  user_id,
  scope,
  tenant_id,
  membership_id,
  expires_at,
  absolute_expires_at
) ON public.sessions TO humora_auth_bootstrap;
GRANT UPDATE (
  scope,
  tenant_id,
  membership_id,
  auth_version,
  updated_at
) ON public.sessions TO humora_auth_bootstrap;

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
  selection_scope public.session_scope;
  selection_tenant_id uuid;
  selection_membership_id text;
  selection_expires_at timestamptz;
  selection_absolute_expires_at timestamptz;
  selected_tenant_id uuid;
  selected_membership_id text;
  selected_auth_version integer;
BEGIN
  SELECT session.scope,
         session.tenant_id,
         session.membership_id,
         session.expires_at,
         session.absolute_expires_at
  INTO selection_scope,
       selection_tenant_id,
       selection_membership_id,
       selection_expires_at,
       selection_absolute_expires_at
  FROM public.sessions AS session
  WHERE session.id = p_session_id
    AND session.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND
    OR selection_scope <> 'TENANT_SELECTION'
    OR selection_tenant_id IS NOT NULL
    OR selection_membership_id IS NOT NULL
    OR selection_expires_at <= statement_timestamp()
    OR selection_absolute_expires_at <= statement_timestamp()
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
