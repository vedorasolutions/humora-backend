CREATE TYPE "session_scope" AS ENUM ('TENANT', 'PLATFORM');

ALTER TABLE "sessions"
  ADD COLUMN "scope" "session_scope" NOT NULL DEFAULT 'TENANT',
  ALTER COLUMN "tenant_id" DROP NOT NULL,
  ALTER COLUMN "membership_id" DROP NOT NULL;

ALTER TABLE public.sessions
  ADD CONSTRAINT sessions_scope_consistency CHECK (
    (scope = 'TENANT' AND tenant_id IS NOT NULL AND membership_id IS NOT NULL)
    OR (scope = 'PLATFORM' AND tenant_id IS NULL AND membership_id IS NULL)
  );

GRANT INSERT, UPDATE ON public.tenants TO humora_auth_bootstrap;
GRANT SELECT, INSERT ON public.tenant_profiles, public.branches, public.tenant_membership_branches
  TO humora_auth_bootstrap;
GRANT INSERT ON public.tenant_memberships, public.tenant_invitations, public.tenant_membership_roles
  TO humora_auth_bootstrap;

CREATE OR REPLACE FUNCTION humora_app.resolve_platform_login_context(
  p_email citext
)
RETURNS TABLE (
  user_id text,
  auth_version integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT administrator.user_id,
         administrator.auth_version
  FROM public.system_administrators AS administrator
  JOIN public.users AS account
    ON account.id = administrator.user_id
  WHERE account.email = p_email
    AND administrator.status = 'ACTIVE'
    AND EXISTS (
      SELECT 1
      FROM public.system_role_assignments AS assignment
      WHERE assignment.user_id = administrator.user_id
    )
  LIMIT 1
$function$;

ALTER FUNCTION humora_app.resolve_platform_login_context(citext)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_platform_login_context(citext)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_platform_login_context(citext)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.is_platform_session_valid(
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
    FROM public.system_administrators AS administrator
    WHERE administrator.user_id = p_user_id
      AND administrator.status = 'ACTIVE'
      AND administrator.auth_version = p_auth_version
  )
$function$;

ALTER FUNCTION humora_app.is_platform_session_valid(text, integer)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.is_platform_session_valid(text, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.is_platform_session_valid(text, integer)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.platform_list_companies()
RETURNS TABLE (
  id uuid,
  slug text,
  name varchar(160),
  status tenant_status,
  created_at timestamptz,
  admin_email text,
  admin_name text,
  admin_membership_status tenant_membership_status,
  pending_invitation_id text,
  pending_invitation_expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT tenant.id,
         tenant.slug::text,
         tenant.name,
         tenant.status,
         tenant.created_at,
         account.email::text AS admin_email,
         account.name AS admin_name,
         membership.status AS admin_membership_status,
         invitation.id AS pending_invitation_id,
         invitation.expires_at AS pending_invitation_expires_at
  FROM public.tenants AS tenant
  LEFT JOIN LATERAL (
    SELECT m.id, m.user_id, m.status
    FROM public.tenant_memberships AS m
    JOIN public.tenant_membership_roles AS mr
      ON mr.tenant_id = m.tenant_id
     AND mr.membership_id = m.id
    JOIN public.tenant_roles AS r
      ON r.tenant_id = mr.tenant_id
     AND r.id = mr.role_id
    WHERE m.tenant_id = tenant.id
      AND r.code = 'TENANT_ADMIN'
    ORDER BY (m.status = 'ACTIVE') DESC, m.created_at ASC
    LIMIT 1
  ) AS membership ON true
  LEFT JOIN public.users AS account
    ON account.id = membership.user_id
  LEFT JOIN public.tenant_invitations AS invitation
    ON invitation.tenant_id = tenant.id
   AND invitation.membership_id = membership.id
   AND invitation.status = 'PENDING'
  ORDER BY tenant.created_at DESC
$function$;

ALTER FUNCTION humora_app.platform_list_companies()
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_list_companies()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_list_companies()
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.platform_create_company(
  p_actor_user_id text,
  p_tenant_id uuid,
  p_slug citext,
  p_company_name text,
  p_branch_id uuid,
  p_membership_id text,
  p_admin_user_id text,
  p_admin_email citext,
  p_invitation_id text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_audit_id uuid
)
RETURNS TABLE (
  id uuid,
  slug text,
  name varchar(160),
  status tenant_status,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  tenant_row public.tenants%ROWTYPE;
  admin_role_id text;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.system_administrators AS administrator
    WHERE administrator.user_id = p_admin_user_id
  ) THEN
    RAISE EXCEPTION 'Platform Super Admin cannot be assigned as a tenant member.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tenants
    (id, slug, name, status, created_at, updated_at)
  VALUES
    (p_tenant_id, lower(p_slug::text)::citext, btrim(p_company_name), 'ACTIVE',
     statement_timestamp(), statement_timestamp())
  RETURNING * INTO tenant_row;

  INSERT INTO public.tenant_profiles
    (tenant_id, display_name, locale, time_zone, created_at, updated_at)
  VALUES
    (tenant_row.id, btrim(p_company_name), 'en', 'UTC',
     statement_timestamp(), statement_timestamp());

  INSERT INTO public.branches
    (id, tenant_id, code, name, status, created_at, updated_at)
  VALUES
    (p_branch_id, tenant_row.id, 'HQ', 'Headquarters', 'ACTIVE',
     statement_timestamp(), statement_timestamp());

  SELECT role.id
  INTO admin_role_id
  FROM public.tenant_roles AS role
  WHERE role.tenant_id = tenant_row.id
    AND role.code = 'TENANT_ADMIN';

  IF admin_role_id IS NULL THEN
    RAISE EXCEPTION 'Default tenant roles were not provisioned.'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.tenant_memberships
    (id, tenant_id, user_id, status, auth_version, created_at, updated_at)
  VALUES
    (p_membership_id, tenant_row.id, p_admin_user_id, 'INVITED', 1,
     statement_timestamp(), statement_timestamp());

  INSERT INTO public.tenant_membership_branches
    (tenant_id, membership_id, branch_id, assigned_by_user_id, assigned_at)
  VALUES
    (tenant_row.id, p_membership_id, p_branch_id, p_actor_user_id,
     statement_timestamp());

  INSERT INTO public.tenant_membership_roles
    (tenant_id, membership_id, role_id, assigned_by_user_id, assigned_at)
  VALUES
    (tenant_row.id, p_membership_id, admin_role_id, p_actor_user_id,
     statement_timestamp());

  INSERT INTO public.tenant_invitations
    (id, tenant_id, membership_id, email, token_hash, status,
     invited_by_user_id, expires_at, created_at, updated_at)
  VALUES
    (p_invitation_id, tenant_row.id, p_membership_id,
     lower(p_admin_email::text)::citext, p_token_hash, 'PENDING',
     p_actor_user_id, p_expires_at, statement_timestamp(), statement_timestamp());

  INSERT INTO public.system_audit_events
    (id, actor_user_id, target_tenant_id, action, target_type, target_id,
     metadata, created_at)
  VALUES
    (p_audit_id, p_actor_user_id, tenant_row.id, 'system.tenants.created',
     'tenant', tenant_row.id::text,
     jsonb_build_object('slug', tenant_row.slug::text),
     statement_timestamp());

  RETURN QUERY
  SELECT tenant_row.id,
         tenant_row.slug::text,
         tenant_row.name,
         tenant_row.status,
         tenant_row.created_at;
END
$function$;

ALTER FUNCTION humora_app.platform_create_company(
  text, uuid, citext, text, uuid, text, text, citext, text, text, timestamptz, uuid
)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_create_company(
  text, uuid, citext, text, uuid, text, text, citext, text, text, timestamptz, uuid
)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_create_company(
  text, uuid, citext, text, uuid, text, text, citext, text, text, timestamptz, uuid
)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.platform_invite_tenant_admin(
  p_actor_user_id text,
  p_tenant_id uuid,
  p_fallback_branch_id uuid,
  p_membership_id text,
  p_admin_user_id text,
  p_admin_email citext,
  p_invitation_id text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_audit_id uuid
)
RETURNS TABLE (
  invitation_id text,
  tenant_slug text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  tenant_row public.tenants%ROWTYPE;
  admin_role_id text;
  branch_id uuid;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.system_administrators AS administrator
    WHERE administrator.user_id = p_admin_user_id
  ) THEN
    RAISE EXCEPTION 'Platform Super Admin cannot be assigned as a tenant member.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO tenant_row
  FROM public.tenants AS tenant
  WHERE tenant.id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF tenant_row.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Company must be active before inviting a Tenant Admin.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.tenant_memberships AS membership
    JOIN public.tenant_membership_roles AS membership_role
      ON membership_role.tenant_id = membership.tenant_id
     AND membership_role.membership_id = membership.id
    JOIN public.tenant_roles AS role
      ON role.tenant_id = membership_role.tenant_id
     AND role.id = membership_role.role_id
    WHERE membership.tenant_id = tenant_row.id
      AND role.code = 'TENANT_ADMIN'
      AND membership.status IN ('ACTIVE', 'INVITED')
  ) THEN
    RAISE EXCEPTION 'Company already has an active or invited Tenant Admin.'
      USING ERRCODE = '23505';
  END IF;

  SELECT role.id
  INTO admin_role_id
  FROM public.tenant_roles AS role
  WHERE role.tenant_id = tenant_row.id
    AND role.code = 'TENANT_ADMIN';

  IF admin_role_id IS NULL THEN
    RAISE EXCEPTION 'Default tenant roles were not provisioned.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT branch.id
  INTO branch_id
  FROM public.branches AS branch
  WHERE branch.tenant_id = tenant_row.id
    AND branch.status = 'ACTIVE'
  ORDER BY (branch.code = 'HQ') DESC, branch.created_at ASC
  LIMIT 1;

  IF branch_id IS NULL THEN
    branch_id := p_fallback_branch_id;
    INSERT INTO public.branches
      (id, tenant_id, code, name, status, created_at, updated_at)
    VALUES
      (branch_id, tenant_row.id, 'HQ', 'Headquarters', 'ACTIVE',
       statement_timestamp(), statement_timestamp());
  END IF;

  INSERT INTO public.tenant_memberships
    (id, tenant_id, user_id, status, auth_version, created_at, updated_at)
  VALUES
    (p_membership_id, tenant_row.id, p_admin_user_id, 'INVITED', 1,
     statement_timestamp(), statement_timestamp());

  INSERT INTO public.tenant_membership_branches
    (tenant_id, membership_id, branch_id, assigned_by_user_id, assigned_at)
  VALUES
    (tenant_row.id, p_membership_id, branch_id, p_actor_user_id,
     statement_timestamp());

  INSERT INTO public.tenant_membership_roles
    (tenant_id, membership_id, role_id, assigned_by_user_id, assigned_at)
  VALUES
    (tenant_row.id, p_membership_id, admin_role_id, p_actor_user_id,
     statement_timestamp());

  INSERT INTO public.tenant_invitations
    (id, tenant_id, membership_id, email, token_hash, status,
     invited_by_user_id, expires_at, created_at, updated_at)
  VALUES
    (p_invitation_id, tenant_row.id, p_membership_id,
     lower(p_admin_email::text)::citext, p_token_hash, 'PENDING',
     p_actor_user_id, p_expires_at, statement_timestamp(), statement_timestamp());

  INSERT INTO public.system_audit_events
    (id, actor_user_id, target_tenant_id, action, target_type, target_id,
     metadata, created_at)
  VALUES
    (p_audit_id, p_actor_user_id, tenant_row.id, 'system.tenants.admin_invited',
     'invitation', p_invitation_id, NULL, statement_timestamp());

  RETURN QUERY
  SELECT p_invitation_id, tenant_row.slug::text, p_expires_at;
END
$function$;

ALTER FUNCTION humora_app.platform_invite_tenant_admin(
  text, uuid, uuid, text, text, citext, text, text, timestamptz, uuid
)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_invite_tenant_admin(
  text, uuid, uuid, text, text, citext, text, text, timestamptz, uuid
)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_invite_tenant_admin(
  text, uuid, uuid, text, text, citext, text, text, timestamptz, uuid
)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.platform_resend_tenant_admin_invitation(
  p_actor_user_id text,
  p_tenant_id uuid,
  p_token_hash text,
  p_expires_at timestamptz,
  p_audit_id uuid
)
RETURNS TABLE (
  invitation_id text,
  email text,
  tenant_slug text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  invitation_row public.tenant_invitations%ROWTYPE;
  resolved_slug text;
BEGIN
  SELECT invitation.*
  INTO invitation_row
  FROM public.tenant_invitations AS invitation
  JOIN public.tenants AS tenant
    ON tenant.id = invitation.tenant_id
  JOIN public.tenant_memberships AS membership
    ON membership.tenant_id = invitation.tenant_id
   AND membership.id = invitation.membership_id
  JOIN public.tenant_membership_roles AS membership_role
    ON membership_role.tenant_id = membership.tenant_id
   AND membership_role.membership_id = membership.id
  JOIN public.tenant_roles AS role
    ON role.tenant_id = membership_role.tenant_id
   AND role.id = membership_role.role_id
  WHERE invitation.tenant_id = p_tenant_id
    AND invitation.status = 'PENDING'
    AND membership.status = 'INVITED'
    AND tenant.status = 'ACTIVE'
    AND role.code = 'TENANT_ADMIN'
  ORDER BY invitation.created_at DESC
  LIMIT 1
  FOR UPDATE OF invitation;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No pending Tenant Admin invitation found for this active company.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT tenant.slug::text
  INTO resolved_slug
  FROM public.tenants AS tenant
  WHERE tenant.id = p_tenant_id;

  UPDATE public.tenant_invitations AS invitation
  SET token_hash = p_token_hash,
      expires_at = p_expires_at,
      updated_at = statement_timestamp()
  WHERE invitation.id = invitation_row.id;

  INSERT INTO public.system_audit_events
    (id, actor_user_id, target_tenant_id, action, target_type, target_id,
     metadata, created_at)
  VALUES
    (p_audit_id, p_actor_user_id, p_tenant_id,
     'system.tenants.invitation_resent', 'invitation', invitation_row.id,
     NULL, statement_timestamp());

  RETURN QUERY
  SELECT invitation_row.id,
         invitation_row.email::text,
         resolved_slug,
         p_expires_at;
END
$function$;

ALTER FUNCTION humora_app.platform_resend_tenant_admin_invitation(
  text, uuid, text, timestamptz, uuid
)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_resend_tenant_admin_invitation(
  text, uuid, text, timestamptz, uuid
)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_resend_tenant_admin_invitation(
  text, uuid, text, timestamptz, uuid
)
  TO humora_auth_runtime;

CREATE OR REPLACE FUNCTION humora_app.platform_update_company_status(
  p_actor_user_id text,
  p_tenant_id uuid,
  p_status tenant_status,
  p_audit_id uuid
)
RETURNS TABLE (
  id uuid,
  slug text,
  name varchar(160),
  status tenant_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  tenant_row public.tenants%ROWTYPE;
BEGIN
  IF p_status NOT IN ('ACTIVE', 'SUSPENDED') THEN
    RAISE EXCEPTION 'Unsupported company status transition.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.tenants AS tenant
  SET status = p_status,
      updated_at = statement_timestamp()
  WHERE tenant.id = p_tenant_id
  RETURNING * INTO tenant_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company not found.'
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.system_audit_events
    (id, actor_user_id, target_tenant_id, action, target_type, target_id,
     metadata, created_at)
  VALUES
    (p_audit_id, p_actor_user_id, tenant_row.id,
     'system.tenants.status_updated', 'tenant', tenant_row.id::text,
     jsonb_build_object('status', p_status::text),
     statement_timestamp());

  RETURN QUERY
  SELECT tenant_row.id,
         tenant_row.slug::text,
         tenant_row.name,
         tenant_row.status;
END
$function$;

ALTER FUNCTION humora_app.platform_update_company_status(
  text, uuid, tenant_status, uuid
)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_update_company_status(
  text, uuid, tenant_status, uuid
)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_update_company_status(
  text, uuid, tenant_status, uuid
)
  TO humora_auth_runtime;
