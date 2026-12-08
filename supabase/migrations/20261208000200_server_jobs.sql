-- The fleet poller and the events check moved from GitHub Actions to the Oracle server (8 Dec 2026, scripts/server/): GitHub's
-- terms do not allow Actions as a 24x7 poller. These three pg_cron jobs only started those GitHub runs, so they stop here.
-- The timed jobs (job-morning, job-night, job-weekly, job-watchdog, job-social) keep calling /api/tick as before.
-- Roll back: schedule them again exactly as below.
--   kd-tick        '*/2 * * * *'      net.http_post('https://kdfoods.vercel.app/api/tick', x-bot-key)
--   kd-tick-force  '1-59/10 * * * *'  net.http_post('https://kdfoods.vercel.app/api/tick?force=1', x-bot-key)
--   job-fleet      '0 * * * *'        net.http_post('https://kdfoods.vercel.app/api/tick?mode=fleet', x-bot-key)
do $$ begin
  perform cron.unschedule('kd-tick') where exists (select 1 from cron.job where jobname = 'kd-tick');
  perform cron.unschedule('kd-tick-force') where exists (select 1 from cron.job where jobname = 'kd-tick-force');
  perform cron.unschedule('job-fleet') where exists (select 1 from cron.job where jobname = 'job-fleet');
end $$;
