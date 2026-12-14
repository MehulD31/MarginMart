-- HSN and GST rate for catalogue items that had none (owner, 14 Dec 2026: "check the Pepsi portal or GoGST, you should find
-- everything"). Sources, read 14 Dec 2026:
--   GoGST product master (Fortifit account, Pepsi purchase invoices): 5550182 AD RUSH ... 300ML CAN = HSN 22029999;
--     8082 GATORADE BLUE BOLT 250ML PET = HSN 22021010
--   Pepsi portal price list (oms_sku base + tax): Ad Rush 40%, Gatorade 250/500ml 40%
-- Gatorade 500ml (8085) is the same drink as 250ml in a larger bottle: same HSN.
-- Only HSN and GST rate change; selling prices include GST and do not move (nothing prices from gst_rate_bp).
update public.pack set hsn = '22029999', gst_rate_bp = 4000 where name_en = 'Ad Rush Can' and coalesce(hsn, '') = '';
update public.pack set hsn = '22021010', gst_rate_bp = 4000 where name_en in ('Gatorade 250ml', 'Gatorade 500ml') and coalesce(hsn, '') = '';

-- A parchi line saved before its item had an HSN / rate (0%, null) takes the catalogue's value on the GST bill.
do $$ declare s text; begin
  select pg_get_functiondef('public.gst_invoice_make(uuid,text,text,text,boolean)'::regprocedure) into s;
  if position('coalesce(l.gst_rate_bp, p.gst_rate_bp, 0) <= 0' in s) = 0 or position('''rate'', coalesce(l.gst_rate_bp, p.gst_rate_bp) / 100.0' in s) = 0 then
    raise exception 'gst_invoice_make pattern missing'; end if;
  s := replace(s, 'coalesce(l.gst_rate_bp, p.gst_rate_bp, 0) <= 0', 'coalesce(nullif(l.gst_rate_bp, 0), p.gst_rate_bp, 0) <= 0');
  s := replace(s, '''rate'', coalesce(l.gst_rate_bp, p.gst_rate_bp) / 100.0', '''rate'', coalesce(nullif(l.gst_rate_bp, 0), p.gst_rate_bp) / 100.0');
  execute s;
end $$;
