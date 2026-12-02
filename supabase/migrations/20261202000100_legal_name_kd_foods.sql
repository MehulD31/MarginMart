-- Pepsi dealership moved from Fortifit Nutrition Private Limited to K.D. Foods (owner, 2 Dec 2026).
-- Only the business's own legal name changes. Old purchases, Pepsi orders and invoices keep their records as they are.
update public.settings set legal_name = 'K.D. Foods' where id = true;
