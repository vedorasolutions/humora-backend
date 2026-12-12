-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "citext";

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'humora_runtime') THEN
    CREATE ROLE humora_runtime NOLOGIN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'humora_auth_runtime') THEN
    CREATE ROLE humora_auth_runtime NOLOGIN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'humora_auth_bootstrap') THEN
    CREATE ROLE humora_auth_bootstrap NOLOGIN BYPASSRLS;
  END IF;
END
$$;

ALTER ROLE humora_runtime
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE humora_auth_runtime
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE humora_auth_bootstrap
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO humora_runtime, humora_auth_runtime;
REVOKE CREATE ON SCHEMA public FROM humora_runtime, humora_auth_runtime;

CREATE SCHEMA IF NOT EXISTS humora_app;
REVOKE ALL ON SCHEMA humora_app FROM PUBLIC;
GRANT USAGE ON SCHEMA humora_app TO humora_runtime;

CREATE OR REPLACE FUNCTION humora_app.current_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $function$
  SELECT NULLIF(current_setting('humora.tenant_id', true), '')::uuid
$function$;

REVOKE ALL ON FUNCTION humora_app.current_tenant_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION humora_app.current_tenant_id() TO humora_runtime;

DO $$
BEGIN
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO humora_runtime, humora_auth_runtime',
    current_database()
  );
END
$$;
