CREATE OR REPLACE FUNCTION humora_app.resolve_auth_login_context(
  p_tenant_slug citext,
  p_email citext,
  p_invitation_token_hash text
)
RETURNS TABLE (
  user_id text,
  tenant_id uuid,
  membership_id text,
  auth_version integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT membership.user_id,
         membership.tenant_id,
         membership.id,
         membership.auth_version
  FROM public.tenant_memberships AS membership
  JOIN public.tenants AS tenant
    ON tenant.id = membership.tenant_id
  JOIN public.users AS account
    ON account.id = membership.user_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'ACTIVE'
    AND account.email = p_email
    AND (
      (
        membership.status = 'ACTIVE'
        AND p_invitation_token_hash IS NULL
      )
      OR (
        membership.status = 'INVITED'
        AND p_invitation_token_hash ~ '^[0-9a-f]{64}$'
        AND EXISTS (
          SELECT 1
          FROM public.tenant_invitations AS invitation
          WHERE invitation.tenant_id = membership.tenant_id
            AND invitation.membership_id = membership.id
            AND invitation.email = p_email
            AND invitation.token_hash = p_invitation_token_hash
            AND invitation.status = 'PENDING'
            AND invitation.expires_at > statement_timestamp()
        )
      )
    )
  LIMIT 1
$function$;

ALTER FUNCTION humora_app.resolve_auth_login_context(citext, citext, text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.resolve_auth_login_context(citext, citext, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.resolve_auth_login_context(citext, citext, text)
  TO humora_auth_runtime;
