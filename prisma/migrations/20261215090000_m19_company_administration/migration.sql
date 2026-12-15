ALTER TABLE public.tenant_audit_events
  ALTER COLUMN actor_membership_id DROP NOT NULL,
  ADD COLUMN platform_actor_id text REFERENCES public.system_administrators(user_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT tenant_audit_actor_kind CHECK (
    (actor_membership_id IS NOT NULL AND platform_actor_id IS NULL)
    OR (actor_membership_id IS NULL AND platform_actor_id IS NOT NULL AND platform_actor_id = actor_user_id)
  );

CREATE FUNCTION humora_app.company_admin_permissions(p_user text, p_version integer, p_company uuid)
RETURNS TABLE(code varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT grant_row.permission_code
  FROM public.tenants t
  JOIN public.tenant_roles r ON r.tenant_id = t.id
  JOIN public.tenant_role_permissions grant_row ON grant_row.tenant_id = t.id AND grant_row.role_id = r.id
  WHERE t.id = p_company AND r.is_system AND r.code = 'TENANT_ADMIN'
    AND humora_app.is_platform_session_valid(p_user, p_version)
    AND EXISTS (SELECT 1 FROM public.system_role_assignments a
                WHERE a.user_id = p_user AND a.role_id = 'system_platform_admin')
$$;
ALTER FUNCTION humora_app.company_admin_permissions(text, integer, uuid) OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.company_admin_permissions(text, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.company_admin_permissions(text, integer, uuid) TO humora_auth_runtime;
