-- Keep the pg_cron run log small (owner OK, 8 Dec 2026). cron.job_run_details held 271k rows / 110 MB of the 161 MB database
-- (the 2-minute tick alone adds ~720 rows a day). It is only the history of scheduled runs, no business data, and nothing in
-- the app reads it. Keep 7 days; a daily job at 03:45 IST trims the rest. The first trim runs now.
delete from cron.job_run_details where end_time < now() - interval '7 days';

do $$ begin
  perform cron.unschedule('cron-log-trim') where exists (select 1 from cron.job where jobname = 'cron-log-trim');
  perform cron.schedule('cron-log-trim', '15 22 * * *', $c$delete from cron.job_run_details where end_time < now() - interval '7 days'$c$);
end $$;
