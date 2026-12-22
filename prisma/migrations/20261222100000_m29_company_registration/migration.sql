ALTER TABLE public.tenant_profiles ADD COLUMN registration_details jsonb;
GRANT UPDATE ON public.tenant_profiles TO humora_auth_bootstrap;

CREATE FUNCTION humora_app.platform_save_company_registration(
  p_tenant_id uuid, p_details jsonb, p_email text, p_mobile text, p_website text, p_address text
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  UPDATE public.tenant_profiles
  SET registration_details = p_details,
      contact_email = p_email,
      contact_number = p_mobile,
      website = p_website,
      address = p_address,
      updated_at = statement_timestamp()
  WHERE tenant_id = p_tenant_id
$function$;
ALTER FUNCTION humora_app.platform_save_company_registration(uuid, jsonb, text, text, text, text)
  OWNER TO humora_auth_bootstrap;
REVOKE ALL ON FUNCTION humora_app.platform_save_company_registration(uuid, jsonb, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.platform_save_company_registration(uuid, jsonb, text, text, text, text) TO humora_auth_runtime;
