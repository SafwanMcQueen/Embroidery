// Runs digitize/export in a persistent child process so a runaway computation
// can never freeze the web server: each task has a hard timeout and the worker
// is killed and respawned if it exceeds it or crashes.
import { fork } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(ROOT, "worker.js");
const TASK_TIMEOUT_MS = Number(process.env.STITCHFORGE_TASK_TIMEOUT_MS || 120000);
const IDLE_KILL_MS = 5 * 60 * 1000;
const MAX_QUEUE = 8;

let worker = null;
let seq = 0;
let inflight = null;
const queue = [];
let idleTimer = null;
let restarts = 0;
let restartWindowStart = 0;

function clearIdle() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleKill() {
  clearIdle();
  if (queue.length || inflight) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (inflight || queue.length || !worker) return;
    const w = worker;
    worker = null;
    try { w.kill(); } catch (err) { /* already gone */ }
  }, IDLE_KILL_MS);
}

function spawn() {
  const w = fork(WORKER, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  w.on("message", (msg) => {
    if (!inflight || msg.id !== inflight.id) return;
    const job = inflight;
    inflight = null;
    clearTimeout(job.timer);
    if (msg.ok) job.resolve(msg.result);
    else job.reject(Object.assign(new Error(msg.error || "Task failed."), { status: 500 }));
    pump();
  });
  w.on("exit", () => {
    if (worker === w) worker = null;
    if (inflight) {
      const job = inflight;
      inflight = null;
      clearTimeout(job.timer);
      job.reject(Object.assign(
        new Error("The digitizing process ended unexpectedly. Please try again."),
        { status: 500 }
      ));
    }
    pump();
  });
  w.on("error", () => { /* surfaced via exit */ });
  return w;
}

function pump() {
  if (inflight || queue.length === 0) return;
  if (!worker) {
    const now = Date.now();
    if (now - restartWindowStart > 30000) { restartWindowStart = now; restarts = 0; }
    if (restarts >= 3) {
      const stuck = queue.splice(0);
      for (const job of stuck) {
        job.reject(Object.assign(
          new Error("The digitizing process keeps crashing - please restart the app."),
          { status: 500 }
        ));
      }
      return;
    }
    restarts += 1;
    worker = spawn();
  }
  clearIdle();
  inflight = queue.shift();
  inflight.timer = setTimeout(() => {
    const job = inflight;
    inflight = null;
    const w = worker;
    worker = null;
    try { if (w) w.kill(); } catch (err) { /* already gone */ }
    job.reject(Object.assign(
      new Error("Digitizing took too long (over 2 minutes) and was stopped. The app is still running - try a simpler image or coarser settings."),
      { status: 500 }
    ));
    pump();
  }, TASK_TIMEOUT_MS);
  worker.send({ id: inflight.id, task: inflight.task, payload: inflight.payload });
}

export function runTask(task, payload) {
  if (queue.length >= MAX_QUEUE) {
    return Promise.reject(Object.assign(
      new Error("Too many jobs are queued - please try again in a moment."),
      { status: 429 }
    ));
  }
  return new Promise((resolve, reject) => {
    queue.push({ id: ++seq, task, payload, resolve, reject });
    pump();
  }).then(
    (value) => { scheduleIdleKill(); return value; },
    (err) => { scheduleIdleKill(); throw err; }
  );
}
