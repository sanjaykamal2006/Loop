-- 20261141: Security Advisor anon-execute cleanup.
-- check_auth_user_email_domain: pure auth.users trigger; trigger execution
--   does not consult EXECUTE, so no client role needs it (20261117 re-granted
--   PUBLIC, undoing 20261021).
-- current_caller_id: RLS/RPC helper for signed-in users only.
-- health_check: keep-alive route now calls it server-side with the
--   service-role key, so anon/authenticated no longer need it.
REVOKE ALL ON FUNCTION public.check_auth_user_email_domain() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_auth_user_email_domain() TO service_role;

REVOKE ALL ON FUNCTION public.current_caller_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_caller_id() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.health_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.health_check() TO service_role;

NOTIFY pgrst, 'reload schema';
