-- More creator partners a week (the plan asks for 125, then 150): web research
-- looks up to 28 times a day instead of 16, so its timer, the address reader's
-- and the scoring run cover 06:00 to 19:59 UTC instead of 07:00 to 16:59.
-- Emails still go out only in the 10:10 to 16:10 rounds.
select cron.unschedule(jobid) from cron.job where jobname = 'partner-research';
select cron.schedule('partner-research', '5,35 6-19 * * 1-5', $$select public.run_ops_cron('partner-research')$$);
select cron.unschedule(jobid) from cron.job where jobname = 'partner-addresses';
select cron.schedule('partner-addresses', '20,40 6-19 * * 1-5', $$select public.run_ops_cron('partner-addresses')$$);
select cron.unschedule(jobid) from cron.job where jobname = 'strategic-partners';
select cron.schedule('strategic-partners', '30 6-19 * * 1-5', 'select public.run_strategic_partners()');
