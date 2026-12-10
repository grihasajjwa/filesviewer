-- Admin-created accounts can choose their own account name. Enforce it at the
-- database level as well as in the Edge Function to avoid duplicate folders.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_unique
ON public.profiles (lower(username))
WHERE username IS NOT NULL;
