-- HSN + GST rate for the last 14 catalogue items without one (owner, 14 Dec 2026). None of them was ever bought, sold,
-- ordered or in stock, so no Pepsi tax invoice names them. Sources, read 14 Dec 2026:
--   Pepsi portal price list (base + tax): every TROP_PR/DELIGHT, FRUITZ and CREAMBELL SKU is 5%.
--   Pepsi's own tax invoices (Varun RV0001603316, and the GoGST product master built from them): Pepsi codes its fruit
--   drinks (4173 TROPICANA SLICE 250ML, 4197 SLICE MANGO 125ML TETRA, 4076 NIMBOOZ) as 22029929 and its milk drinks
--   (8624/8628/8629 CREAMBELL) as 22029939.
--   So: Tropicana Delight / Fruitz / "Trop" packs = fruit drink 22029929 @ 5%; "VAD" (value added dairy, Creambell sizes:
--   MRP 20 x 30 and MRP 30 x 24, as CREAMBELL KESAR 180ML and the 180ML PET flavours) = 22029939 @ 5%.
-- Check against the first Pepsi bill that carries one of these; the Purchases reconcile already compares every bill line.
update public.pack set hsn = '22029929', gst_rate_bp = 500
 where coalesce(hsn, '') = '' and (name_en like 'Trop%' or name_en = 'Mix Fruit / Apple / Litchi Tetra 125ml');
update public.pack set hsn = '22029939', gst_rate_bp = 500
 where coalesce(hsn, '') = '' and name_en in ('VAD (MRP 20)', 'VAD Rest (MRP 30)');
