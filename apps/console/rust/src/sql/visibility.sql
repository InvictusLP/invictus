-- These pages rely on a full SELECT policy, with column grants limiting what they see.
SELECT current_user = 'console'
  AND bool_or(permissive = 'PERMISSIVE' AND 'console' = ANY(roles) AND qual = 'true')
  AND bool_and(permissive <> 'RESTRICTIVE')
FROM pg_policies
WHERE schemaname = $1::text AND tablename = $2::text AND cmd IN ('SELECT','ALL')
