// The studio laptop's master agent: drains the operator console's GPU master
// queue. The console (phone, any computer) POSTs /api/clips/<id>/master which
// queues a row in master_queue; this agent polls that table over ssh and runs
// the local GPU master pass (tools/master-pass.mjs) for each queued clip.
//
//   node tools/master-agent.mjs            poll every 60s until Ctrl+C
//   node tools/master-agent.mjs --once     drain the queue once and exit
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST = "root@45.76.15.204";
const KEY = path.join(os.homedir(), ".ssh", "echoforge_vultr");
const ONCE = process.argv.includes("--once");
const POLL_MS = 60_000;

function ssh(remote) {
  const r = spawnSync("ssh", ["-i", KEY, "-o", "ConnectTimeout=20", HOST, remote], {
    stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`ssh failed: ${String(r.stderr).slice(-200)}`);
  return r.stdout;
}
// All queue reads/writes go through node:sqlite on the server (no sqlite3 CLI there).
function q(sql, ...args) {
  const js = `import {DatabaseSync} from "node:sqlite";
const db=new DatabaseSync("/home/echoforge/app/data/echoforge.db");
const r=db.prepare(${JSON.stringify(sql)}).${sql.trim().toUpperCase().startsWith("SELECT") ? "all" : "run"}(...${JSON.stringify(args)});
console.log(JSON.stringify(r));`;
  return JSON.parse(ssh(`node --input-type=module -e '${js.replace(/'/g, `'\\''`)}'`));
}
const now = () => new Date().toISOString();

function drain() {
  const jobs = q("SELECT clip_id AS id FROM master_queue WHERE status='queued' ORDER BY requested_at");
  if (!jobs.length) return 0;
  for (const { id } of jobs) {
    console.log(`[agent] ${now()} mastering ${id}…`);
    // When this job was asked for. A frame fixed while the pass is running asks
    // for the master again: the console leaves a running job 'running' and only
    // moves requested_at.
    const asked = q("SELECT requested_at AS r FROM master_queue WHERE clip_id=?", id)[0]?.r;
    q("UPDATE master_queue SET status='running', updated_at=? WHERE clip_id=?", now(), id);
    const r = spawnSync(process.execPath, [path.join(HERE, "master-pass.mjs"), id], {
      stdio: "inherit",
      timeout: 2 * 60 * 60 * 1000,
    });
    const ok = r.status === 0;
    // One statement decides how the job ends: failed if the pass failed; back
    // in the queue if it was asked for again while the pass ran (the film just
    // written does not have that fix); otherwise done. Deciding inside the
    // UPDATE leaves no gap between looking and writing for a request to fall in.
    q(
      "UPDATE master_queue SET status = CASE WHEN ? = 0 THEN 'failed' WHEN requested_at = ? THEN 'done' ELSE 'queued' END, updated_at=?, note=? WHERE clip_id=?",
      ok ? 1 : 0, asked ?? "", now(), ok ? null : `exit ${r.status}`, id
    );
    let end = ok ? "done" : "failed";
    try {
      end = q("SELECT status AS s FROM master_queue WHERE clip_id=?", id)[0]?.s ?? end;
    } catch {
      /* only for the line below; the job's state is already written */
    }
    console.log(`[agent] ${id} ${end === "queued" ? "DONE - asked for again meanwhile, back in the queue" : ok ? "DONE" : "FAILED"}`);
  }
  return jobs.length;
}

// A pass that was running when the agent last stopped (a closed window, a
// crash, a power cut) left its job 'running' - and nothing ever takes a running
// job, so every later request for that film was silently swallowed. A pass is
// killed after two hours, so a job still 'running' three hours after its last
// update is such a leftover: it goes back in the queue.
function recover() {
  const cutoff = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const r = q("UPDATE master_queue SET status='queued', updated_at=? WHERE status='running' AND updated_at < ?", now(), cutoff);
  if (r?.changes) console.log(`[agent] ${r.changes} job(s) left running by an earlier session are back in the queue`);
}

console.log(`[agent] GPU master agent up (${ONCE ? "single pass" : "polling every 60s"}) — Ctrl+C to stop`);
try {
  recover();
} catch (e) {
  console.log(`[agent] ${now()} could not check for leftover jobs (offline?): ${String(e).slice(0, 100)}`);
}
for (;;) {
  try {
    drain();
  } catch (e) {
    console.log(`[agent] ${now()} poll failed (offline?): ${String(e).slice(0, 100)}`);
  }
  if (ONCE) break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
