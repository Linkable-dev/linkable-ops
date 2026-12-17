-- Web research is where creator partners are found, so it gets a timer of its
-- own (/api/cron/partner-research), every half hour of the working day. The
-- app decides whether a look is needed (its daily number, and how many people
-- already wait to be read). partner-extras no longer runs it.
select cron.unschedule(jobid) from cron.job where jobname = 'partner-research';
select cron.schedule('partner-research', '5,35 7-16 * * 1-5', $$select public.run_ops_cron('partner-research')$$);
