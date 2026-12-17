-- The addresses of the people web research found get a timer of their own
-- (/api/cron/partner-addresses). They used to be read only by partner-extras,
-- which has no time for them on the hours web research runs, and research now
-- runs four times a day.
select cron.unschedule(jobid) from cron.job where jobname = 'partner-addresses';
select cron.schedule('partner-addresses', '20,40 7-16 * * 1-5', $$select public.run_ops_cron('partner-addresses')$$);
