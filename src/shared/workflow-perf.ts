/** Mirrored by the management experience recorder. Only fixed labels. */
export const WORKFLOW_PERF_NAMES=[
  'workflow.tick.start','workflow.tick.end','workflow.tick.watchdog',
  'workflow.skip.busy','workflow.skip.running','workflow.skip.pending_io','workflow.busy_override',
  'workflow.job.done','workflow.job.timeout','workflow.job.cancelled','workflow.job.error','workflow.job.ready',
  'workflow.wait.queue','workflow.wait.match','workflow.wait.manifest','workflow.wait.hash',
  'workflow.wait.receipt','workflow.wait.export','workflow.wait.prefetch','workflow.wait.preview',
  'workflow.wait.recovery','workflow.wait.registration','workflow.wait.maintenance',
  'workflow.jobs.processed',
] as const;
