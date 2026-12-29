-- Provision new credentials in the same transaction as the employee and membership.
CREATE FUNCTION humora_app.create_employee_credential(
  p_user_id text, p_account_id text, p_email text, p_name text, p_password_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NULLIF(current_setting('humora.tenant_id', true), '') IS NULL THEN
    RAISE EXCEPTION 'Tenant context required';
  END IF;

  INSERT INTO public.users (id, email, name, email_verified, updated_at)
  VALUES (p_user_id, lower(p_email), p_name, false, CURRENT_TIMESTAMP)
  ON CONFLICT (email) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.accounts (id, account_id, provider_id, user_id, password, updated_at)
  VALUES (p_account_id, p_user_id, 'credential', p_user_id, p_password_hash, CURRENT_TIMESTAMP);
  RETURN true;
END;
$function$;
ALTER FUNCTION humora_app.create_employee_credential(text, text, text, text, text)
  OWNER TO humora_auth_runtime;
REVOKE ALL ON FUNCTION humora_app.create_employee_credential(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.create_employee_credential(text, text, text, text, text) TO humora_runtime;
