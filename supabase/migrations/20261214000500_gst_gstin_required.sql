-- GST bills need the buyer's GSTIN (owner, 14 Dec 2026: "make GST input mandatory"). KD/26-27/0001 went out as
-- "Unregistered" because the GSTIN box was skipped. The form already requires it; the database refuses it too, so no
-- other path (Telegram, a script) can make a bill without one. Bills already made are not touched.
do $$ declare s text; begin
  select pg_get_functiondef('public.gst_invoice_make(uuid,text,text,text,boolean)'::regprocedure) into s;
  if position('if v_gstin is not null and v_gstin !~' in s) = 0 then raise exception 'gst_invoice_make pattern missing'; end if;
  s := replace(s, 'if v_gstin is not null and v_gstin !~', 'if v_gstin is null then raise exception ''GSTIN_REQUIRED''; end if;
  if v_gstin is not null and v_gstin !~');
  execute s;
end $$;
