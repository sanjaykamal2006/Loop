-- Account deletion was broken in production: delete_user_avatars() (trigger
-- on profiles delete) and tools_delete_user_assets() both ran
-- DELETE FROM storage.objects, which Supabase blocks with
-- storage.protect_delete() (42501 "Direct deletion from storage tables is
-- not allowed. Use the Storage API instead."). The whole delete rolled
-- back, so in-app deletion (and Supabase Auth UI deletion) always failed.
--
-- Avatar objects are removed through the Storage API by the account-delete
-- route (service role, before any account rows are touched; a storage
-- failure aborts deletion before anything else changes). SQL must never
-- delete storage rows again.
DROP TRIGGER IF EXISTS trg_delete_user_avatars ON public.profiles;
DROP FUNCTION IF EXISTS public.delete_user_avatars();

-- Keep the message scrub; drop the storage.objects delete.
CREATE OR REPLACE FUNCTION public.tools_delete_user_assets(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user id required';
  END IF;

  UPDATE public.messages
  SET content = '[Message removed: account deleted]'
  WHERE user_id = p_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.tools_delete_user_assets(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.tools_delete_user_assets(uuid) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
