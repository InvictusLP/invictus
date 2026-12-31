JOIN (
  SELECT own.id AS held_by, shown.*
  FROM wallet.wallets own
  JOIN wallet.wallets shown ON shown.principal_id = own.principal_id AND shown.vm = own.vm
    AND shown.address = own.address AND shown.removed_at IS NULL
  OFFSET 0
) w ON w.held_by = h.wallet_id
