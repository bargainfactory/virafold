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
  return JSON.parse(ssh(`node --input-type=module -e '${js.replace(/'/g, `'\\''`)}' 2>/dev/null`));
}
const now = () => new Date().toISOString();

function drain() {
  const jobs = q("SELECT clip_id AS id FROM master_queue WHERE status='queued' ORDER BY requested_at");
  if (!jobs.length) return 0;
  for (const { id } of jobs) {
    console.log(`[agent] ${now()} mastering ${id}…`);
    q("UPDATE master_queue SET status='running', updated_at=? WHERE clip_id=?", now(), id);
    const r = spawnSync(process.execPath, [path.join(HERE, "master-pass.mjs"), id], {
      stdio: "inherit",
      timeout: 2 * 60 * 60 * 1000,
    });
    const ok = r.status === 0;
    q("UPDATE master_queue SET status=?, updated_at=?, note=? WHERE clip_id=?",
      ok ? "done" : "failed", now(), ok ? null : `exit ${r.status}`, id);
    console.log(`[agent] ${id} ${ok ? "DONE" : "FAILED"}`);
  }
  return jobs.length;
}

console.log(`[agent] GPU master agent up (${ONCE ? "single pass" : "polling every 60s"}) — Ctrl+C to stop`);
for (;;) {
  try {
    drain();
  } catch (e) {
    console.log(`[agent] ${now()} poll failed (offline?): ${String(e).slice(0, 100)}`);
  }
  if (ONCE) break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
