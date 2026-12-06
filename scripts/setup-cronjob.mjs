#!/usr/bin/env node
/**
 * Create or update the external cron-job.org schedule that starts the
 * "Secretary catch-up" GitHub Actions workflow.
 *
 * Required environment variables:
 *   CRONJOB_API_KEY  cron-job.org -> Console -> Settings -> API key
 *   GITHUB_TOKEN     fine-grained PAT with "Actions: write" on the repo
 *
 * Optional:
 *   GITHUB_REPO      default: Crazy-Chicken/tg_secretary_bot
 *   GITHUB_WORKFLOW  default: catchup.yml
 *   GITHUB_REF       default: main
 *
 * The script is idempotent: it updates the existing job with the same title
 * instead of creating duplicates.
 */
const CRONJOB_API = process.env.CRONJOB_API || 'https://api.cron-job.org';
const TITLE = 'Secretary catch-up';
const REPO = process.env.GITHUB_REPO || 'Crazy-Chicken/tg_secretary_bot';
const WORKFLOW = process.env.GITHUB_WORKFLOW || 'catchup.yml';
const REF = process.env.GITHUB_REF || 'main';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const CRONJOB_API_KEY = process.env.CRONJOB_API_KEY || '';

if (!CRONJOB_API_KEY) {
  console.error('Set CRONJOB_API_KEY (cron-job.org -> Console -> Settings -> API key).');
  process.exit(1);
}
if (!GITHUB_TOKEN) {
  console.error('Set GITHUB_TOKEN (fine-grained PAT with Actions: write).');
  process.exit(1);
}

const githubHeaders = {
  Authorization: `Bearer ${GITHUB_TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'Content-Type': 'application/json',
};

const job = {
  title: TITLE,
  enabled: true,
  saveResponses: true,
  url: `https://api.github.com/repos/${REPO}/actions/workflows/${encodeURIComponent(WORKFLOW)}/dispatches`,
  requestMethod: 1, // POST
  requestTimeout: 30,
  schedule: {
    timezone: 'UTC',
    expiresAt: 0,
    hours: [-1], // every hour
    mdays: [-1], // every day of month
    minutes: [7, 37], // :07 and :37, every 30 minutes
    months: [-1], // every month
    wdays: [-1], // every day of week
  },
  extendedData: {
    headers: githubHeaders,
    body: JSON.stringify({ ref: REF }),
  },
  notification: {
    onFailure: true,
    onFailureCount: 1,
    onSuccess: true,
    onDisable: true,
    mode: 1, // account email / all configured channels
  },
};

async function api(method, path, body) {
  const res = await fetch(`${CRONJOB_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${CRONJOB_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(
      `cron-job.org ${method} ${path}: HTTP ${res.status} ${data?.message || text.slice(0, 300)}`,
    );
  }
  return data;
}

function formatNext(ts) {
  if (!ts) return 'not scheduled';
  return new Date(ts * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

async function main() {
  const list = await api('GET', '/jobs');
  const existing = (list?.jobs || []).filter((j) => j.title === TITLE);

  if (existing.length > 1) {
    throw new Error(`Found ${existing.length} cron-job.org jobs titled "${TITLE}". Delete the duplicates first.`);
  }

  let jobId;
  let action;
  if (existing.length === 1) {
    jobId = existing[0].jobId;
    await api('PATCH', `/jobs/${jobId}`, { job });
    action = 'updated';
  } else {
    const created = await api('PUT', '/jobs', { job });
    jobId = created?.jobId;
    action = 'created';
  }

  if (!jobId) throw new Error('cron-job.org did not return a job id.');

  const details = await api('GET', `/jobs/${jobId}`);
  const d = details?.jobDetails || {};
  console.log(`✓ External cron ${action}: ${TITLE} (job ${jobId})`);
  console.log(`  URL: ${d.url || job.url}`);
  console.log('  Schedule: every hour at :07 and :37 UTC');
  console.log(`  Enabled: ${d.enabled ? 'yes' : 'no'}`);
  if (d.nextExecution) console.log(`  Next run: ${formatNext(d.nextExecution)}`);
  console.log('');
  console.log('Test the full chain now:');
  console.log('  GITHUB_TOKEN=... ./scripts/dispatch-catchup.sh');
  console.log('Then check Actions for a run with event "workflow_dispatch".');
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
