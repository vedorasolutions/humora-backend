GRANT SELECT (user_id, membership_id, tenant_id, scope, expires_at, absolute_expires_at, auth_version) ON public.sessions TO humora_auth_bootstrap;
GRANT SELECT (tenant_id) ON public.employees TO humora_auth_bootstrap;

CREATE FUNCTION humora_app.platform_employee_counts()
RETURNS TABLE (tenant_id uuid, employee_count integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT e.tenant_id, count(*)::integer
  FROM public.employees e
  GROUP BY e.tenant_id
$$;
ALTER FUNCTION humora_app.platform_employee_counts() OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_employee_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_employee_counts() TO humora_auth_runtime;

CREATE FUNCTION humora_app.platform_active_users()
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(DISTINCT s.user_id)::integer
  FROM public.sessions s
  JOIN public.tenant_memberships m ON m.id = s.membership_id AND m.tenant_id = s.tenant_id AND m.user_id = s.user_id
  JOIN public.tenants t ON t.id = m.tenant_id
  WHERE s.scope = 'TENANT' AND s.expires_at > now() AND s.absolute_expires_at > now()
    AND m.status = 'ACTIVE' AND t.status = 'ACTIVE' AND s.auth_version = m.auth_version
$$;
ALTER FUNCTION humora_app.platform_active_users() OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_active_users() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_active_users() TO humora_auth_runtime;
