import { makeReceiptBackup } from "./receipt-backup.js";
import { createReceiptBatchClient, createReceiptOutbox } from './receipt-batch.js';

// Ship with the dedicated server path disabled until migration and real
// Postgres verification. Existing v2 journals can still be drained.
const enrollCountedStarts = false;
const projectUrl = 'https://mlpnjgezrnhdxsxolyzj.supabase.co';
const publicKey = 'sb_publishable_drzcy0v97knU6FgjqSgBHw_0A9XPdFM';
const nameKey = 'ikagetto:ranking:name-v1';
const queuePrefix = 'ikagetto:ranking:pending-v1:';
const modes = new Set(['fishing', 'butcher', 'cooking']);
const queue = new Map();
const sending = new Map();
const needsDurable = new Set();
const recovered = new Set();
const conflicts = new Set();
const ownership = new Map();
const legacyHolds = new Map();
const legacyHoldPrefix = 'ikagetto:ranking:legacy-hold-v1:';
let ownerId;
const runResults = new WeakMap();
const finishObservations = new WeakMap();
const awaitingBatchStart = new Set();

// Test mode: ?mockRanking=1 keeps every ranking call in memory (nothing is sent or
// queued), so local checks never write to the real leaderboard.
const mockRanking = (() => {
  try { return new URLSearchParams(globalThis.location?.search).get('mockRanking') === '1'; } catch { return false; }
})();

export function isMockRanking() {
  return mockRanking;
}

const mockState = { plays: { fishing: 0, butcher: 0, cooking: 0 }, runs: new Map(), best: new Map() };

function mockRpc(route, params) {
  if (route === 'ikagetto_start_v1') {
    if (!mockState.runs.has(params.p_run_id)) {
      mockState.runs.set(params.p_run_id, { mode: params.p_mode, name: params.p_display_name, score: null });
      mockState.plays[params.p_mode] += 1;
    }
    return 'accepted';
  }
  if (route === 'ikagetto_finish_v1' || route === 'ikagetto_fishing_finish_v2') {
    const run = mockState.runs.get(params.p_run_id);
    if (!run) throw Object.assign(new Error('ikagetto_unknown_run'), { permanent: true });
    const max = run.mode === 'fishing' ? 80000 : 50000;
    if (!Number.isInteger(params.p_score) || params.p_score < 0 || params.p_score > max) {
      throw Object.assign(new Error('ikagetto_invalid_finish'), { permanent: true });
    }
    run.score = params.p_score;
    const key = run.mode + ':' + (run.name || '');
    if (run.name) {
      const prev = mockState.best.get(key);
      if (!prev || prev.score < run.score) {
        mockState.best.set(key, {
          mode: run.mode, display_name: run.name, score: run.score,
          length_meters: params.p_length_meters ?? null, weight_kg: params.p_weight_kg ?? null, elapsed_ms: params.p_elapsed_ms ?? null,
        });
      }
    }
    const higher = [...mockState.best.values()].filter(b => b.mode === run.mode && b.score > run.score).length;
    return [{ rank: run.name ? higher + 1 : null, play_count: mockState.plays[run.mode] }];
  }
  if (route === 'ikagetto_stats_v1') {
    const { fishing, butcher, cooking } = mockState.plays;
    const names = new Set([...mockState.best.values()].map(b => b.display_name));
    return [{ total_play_count: fishing, player_count: names.size, fishing, butcher, cooking }];
  }
  const mode = params.p_mode || 'fishing';
  const rows = [...mockState.best.values()].filter(b => b.mode === mode).sort((a, b) => b.score - a.score)
    .map((b, i) => ({ rank: i + 1, ...b }));
  const offset = params.p_offset || 0;
  const limit = params.p_limit || 30;
  const page = rows.slice(offset, offset + limit);
  if (route === 'ikagetto_board_page_v3') return page.map(r => ({ ...r, has_more: rows.length > offset + limit }));
  return page;
}

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStorage(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function validName(name) {
  if (typeof name !== 'string' || [...name].length > 20) return false;
  if (/[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b\u2060]/u.test(name)) return false;
  if ([...name.normalize('NFKC').trim().replace(/\s+/gu, ' ')].length > 20) return false;
  return name === '' || /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(name);
}

const savedName = readStorage(nameKey);
let playerName = validName(savedName) ? savedName : '';

export function getPlayerName() {
  return playerName;
}

export function setPlayerName(value) {
  if (typeof value !== 'string') return false;
  const next = value.trim();
  if (!validName(next)) return false;
  playerName = next;
  writeStorage(nameKey, next);
  return true;
}

async function rpc(route, params = {}, keepalive = false) {
  if (mockRanking) return mockRpc(route, params);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${projectUrl}/rest/v1/rpc/${route}`, {
      method: 'POST',
      headers: { apikey: publicKey, 'Content-Type': 'application/json' },
      credentials: 'omit',
      ...(keepalive ? { keepalive: true } : {}),
      redirect: 'error',
      body: JSON.stringify(params),
      signal: controller.signal,
    });
    if ((route === 'ikagetto_start_batch_v1' || route === 'ikagetto_start_v1') && [429, 503].includes(response.status)) {
      // A gateway may answer with HTML or an empty body. Read pacing before
      // trying to decode any body, and keep the original batch in the queue.
      const header = response.headers.get('retry-after')?.trim() ?? '';
      const seconds = /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
      void response.body?.cancel().catch(() => {});
      const delay = Number.isFinite(seconds) ? Math.max(0, Math.min(3600, seconds)) : 0;
      if (route === 'ikagetto_start_batch_v1') return { status: 'retry', retry_after_seconds: delay };
      throw Object.assign(new Error('Legacy start temporarily deferred'), { retryAt: Math.ceil(Date.now() + delay * 1000) });
    }
    const data = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(data.message || 'Ranking request failed'), {
        permanent: data.code === '22023',
      });
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function firstRow(data) {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') throw new Error('Missing ranking data');
  return row;
}

function count(value) {
  const result = Number(value);
  if (value == null || !Number.isSafeInteger(result) || result < 0) {
    throw new Error('Invalid ranking count');
  }
  return result;
}

export async function getRankingStats() {
  const row = firstRow(await rpc('ikagetto_stats_v1'));
  return {
    total_play_count: count(row.total_play_count),
    player_count: count(row.player_count),
    fishing: count(row.fishing),
    butcher: count(row.butcher),
    cooking: count(row.cooking),
  };
}

export async function getRankingBoard(mode, limit = 30) {
  if (!modes.has(mode)) throw new TypeError('Invalid game mode');
  const rows = mode === 'fishing'
    ? await rpc('ikagetto_fishing_board_v2', { p_limit: limit })
    : await rpc('ikagetto_board_v1', { p_mode: mode, p_limit: limit });
  return boardRecords(mode, rows);
}

export async function getRankingBoardPage(mode, offset, limit) {
  if (!modes.has(mode)) throw new TypeError('Invalid game mode');
  const rows = await rpc('ikagetto_board_page_v3', {
    p_mode: mode,
    p_offset: offset,
    p_limit: limit,
  });
  const records = boardRecords(mode, rows);
  return { records, hasMore: rows[0]?.has_more === true };
}

function boardRecords(mode, rows) {
  if (!Array.isArray(rows)) throw new Error('Invalid ranking board');
  return rows.map(row => ({
    rank: count(row.rank),
    display_name: String(row.display_name),
    score: count(row.score),
    metrics: mode === 'fishing' && validMetrics(row) ? {
      length_meters: row.length_meters, weight_kg: row.weight_kg, elapsed_ms: row.elapsed_ms,
    } : null,
  }));
}

function sameJob(a, b) {
  return a && b && a.operation === b.operation && a.run?.mode === b.run?.mode &&
    a.run?.name === b.run?.name && a.run?.id === b.run?.id &&
    a.run?.batch === b.run?.batch && a.run?.startedAt === b.run?.startedAt &&
    a.score === b.score && a.metrics?.length_meters === b.metrics?.length_meters &&
    a.metrics?.weight_kg === b.metrics?.weight_kg && a.metrics?.elapsed_ms === b.metrics?.elapsed_ms;
}

let backup;
function getBackup() {
  if (mockRanking || !globalThis.indexedDB) return null;
  backup ??= makeReceiptBackup(globalThis.indexedDB, sameJob);
  return backup;
}
function releaseOwnership(key) {
  const entry = ownership.get(key);
  if (!entry) return;
  ownership.delete(key);
  entry.release();
}

function acquireOwnership(key) {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) return null;
  const current = ownership.get(key);
  if (current) return current.ready;
  let release, ready;
  const hold = new Promise(resolve => { release = resolve; });
  const entry = { ready: new Promise(resolve => { ready = resolve; }), release };
  ownership.set(key, entry);
  Promise.resolve().then(() => locks.request(key, { ifAvailable: true }, lock => {
    if (!lock || ownership.get(key) !== entry) {
      if (ownership.get(key) === entry) ownership.delete(key);
      ready(false);
      return;
    }
    ready(true);
    return hold;
  })).catch(() => {
    if (ownership.get(key) === entry) ownership.delete(key);
    ready(false);
  });
  return entry.ready;
}

// Preserve starts that have not reached either durable journal, without
// waiting for an IndexedDB open when a page is about to leave.
function recoverStartPrimary() {
  if (mockRanking) return;
  for (const key of needsDurable) {
    const job = queue.get(key);
    if (job?.operation !== 'start' || conflicts.has(key)) continue;
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null && !sameJob(JSON.parse(raw), job)) continue;
      if (raw !== null) needsDurable.delete(key);
      else if (writeStorage(key, JSON.stringify({...job, recoveredPrimary: true}))) {
        job.recoveredPrimary = true;
        needsDurable.delete(key);
      }
    } catch { /* Do not replace an unreadable or unrelated receipt. */ }
  }
}

function remember(job) {
  const key = queuePrefix + job.operation + ':' + job.run.id;
  const old = queue.get(key);
  if (old && !sameJob(old, job)) { conflicts.add(key); return key; }
  queue.set(key, job);
  if (!mockRanking && !writeStorage(key, JSON.stringify(job))) needsDurable.add(key);
  return key;
}

async function remove(key) {
  const job = queue.get(key);
  if (job && recovered.has(key)) {
    try { await getBackup()?.remove(key, job); }
    catch { /* A retry uses the same immutable server id. */ }
  }
  releaseOwnership(key);
  queue.delete(key);
  awaitingBatchStart.delete(key);
  needsDurable.delete(key);
  recovered.delete(key);
  try { localStorage.removeItem(key); } catch { /* The server accepts retries safely. */ }
}

function validJob(key, job) {
  return job && ['start', 'finish'].includes(job.operation) &&
    modes.has(job.run?.mode) && validName(job.run.name) &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(job.run.id) &&
    key === queuePrefix + job.operation + ':' + job.run.id &&
    (job.run.batch !== true || (Number.isSafeInteger(job.run.startedAt) && job.run.startedAt >= 0)) &&
    (job.operation === 'start' || (validScore(job.score, job.run.mode) &&
      (job.metrics == null || (job.run.mode === 'fishing' && validMetrics(job.metrics)))));
}

async function restoreBackup() {
  try {
    for (const {key,job} of await getBackup()?.pending() ?? []) {
      if (!validJob(key, job)) continue;
      const local = queue.get(key);
      if (local && !sameJob(local, job)) { conflicts.add(key); continue; }
      if (!local) queue.set(key, job);
      recovered.add(key);
    }
  } catch { /* Keep unreadable jobs in their original local storage. */ }
}

function restoreQueue() {
  if (mockRanking) return;
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(queuePrefix) || queue.has(key)) continue;
      try {
        const job = JSON.parse(readStorage(key));
        if (validJob(key, job)) {
          queue.set(key, job);
        }
      } catch { /* Ignore only this damaged item. */ }
    }
  } catch { /* Storage may be disabled by the browser. */ }
}

// Fishing goes up to 80,000 (31m-50m colossal catches); butchering and cooking stay at 50,000.
// These limits match supabase/ikagetto-colossal-metrics-v4.sql.
export const MAX_SCORE = Object.freeze({ fishing: 80000, butcher: 50000, cooking: 50000 });

function validScore(score, mode = 'fishing') {
  return Number.isInteger(score) && score >= 0 && score <= (MAX_SCORE[mode] ?? 50000);
}

function validMetrics({ length_meters, weight_kg, elapsed_ms }) {
  return Number.isInteger(length_meters) && length_meters >= 1 && length_meters <= 50 &&
    Number.isInteger(weight_kg) && weight_kg >= 1 && weight_kg <= 45000 &&
    Number.isInteger(elapsed_ms) && elapsed_ms >= 0 && elapsed_ms <= 2147483647;
}

const batches = new Map();
function batch(mode) {
  if (!batches.has(mode)) batches.set(mode, createReceiptBatchClient({
    outbox: createReceiptOutbox({
      indexedDB: globalThis.indexedDB, keyRange: globalThis.IDBKeyRange,
      uuid: () => crypto.randomUUID(), dbName: 'ikagetto-start-receipts:v2:' + mode,
    }),
    uuid: () => crypto.randomUUID(),
    online: () => navigator.onLine !== false,
    transport: payload => rpc('ikagetto_start_batch_v1', { ...payload, p_mode: mode }, true),
  }));
  return batches.get(mode);
}

function localLegacyDue(mode) {
  const disk = Number(readStorage(legacyHoldPrefix + mode));
  return Math.max(legacyHolds.get(mode) ?? 0, Number.isSafeInteger(disk) && disk >= 0 ? disk : 0);
}
async function legacyDue(mode) {
  const local = localLegacyDue(mode);
  try { return Math.max(local, (await getBackup()?.legacyDue(mode)) ?? 0); }
  catch { return local; }
}
async function deferLegacy(mode, due) {
  const next = Math.max(localLegacyDue(mode), due);
  legacyHolds.set(mode, next);
  writeStorage(legacyHoldPrefix + mode, String(next));
  try {
    const durable = await getBackup()?.deferLegacy(mode, next);
    if (Number.isSafeInteger(durable) && durable > next) legacyHolds.set(mode, durable);
  } catch { /* LocalStorage or the current tab can still retain the deadline. */ }
  return legacyHolds.get(mode);
}

function sendStart(run) {
  return rpc('ikagetto_start_v1', {
    p_run_id: run.id,
    p_mode: run.mode,
    p_display_name: run.name || null,
  });
}

function sync(key) {
  if (sending.has(key)) return sending.get(key);
  const job = queue.get(key);
  if (!job) return Promise.resolve(null);

  let temporaryPrimaryOwner = false;
  const operation = async () => {
    try {
      if (conflicts.has(key)) return null;
      if (job.operation === 'start' && job.run.batch !== true && !mockRanking) {
        const due = await legacyDue(job.run.mode);
        if (due > Date.now()) {
          scheduleRetry(due - Date.now());
          return null;
        }
      }
      const journal = getBackup();
      // Reserve locally recovered work for the current tab until it sends or
      // goes away. A second tab must not race a page still displaying a result.
      if (needsDurable.has(key)) {
        const owned = acquireOwnership(key);
        if (owned && !await owned) { scheduleRetry(); return null; }
        if (!await journal?.put(key, job)) { releaseOwnership(key); scheduleRetry(); return null; }
        recovered.add(key);
        needsDurable.delete(key);
      }
      const alternate = await journal?.get(key);
      if (alternate && !sameJob(alternate.job, job)) {
        releaseOwnership(key);
        conflicts.add(key);
        return null;
      }
      if (alternate) recovered.add(key);
      if (recovered.has(key)) {
        const owned = acquireOwnership(key);
        if (owned && !await owned) return null;
        const saved = await journal?.get(key);
        if (!saved) {
          // The tab that held the lock committed the result and removed its
          // exact backup. Retire this stale in-memory copy without resending.
          releaseOwnership(key);
          queue.delete(key);
          recovered.delete(key);
          awaitingBatchStart.delete(key);
          return null;
        }
        if (!sameJob(saved.job, job)) { conflicts.add(key); releaseOwnership(key); return null; }
        if (!owned && !await journal.claim(key, job, (ownerId ??= crypto.randomUUID()), Date.now()))
          return null;
      }
      const { run } = job;
      if (job.operation === 'start') {
        if (run.batch === true && !mockRanking) {
          await batch(run.mode).append(run.id, run.startedAt, run.name);
        } else {
          if (!mockRanking && globalThis.navigator?.onLine === false) return null;
          if (!mockRanking && !recovered.has(key)) {
            const acquired = acquireOwnership(key);
            if (acquired && !await acquired) { scheduleRetry(); return null; }
            temporaryPrimaryOwner = Boolean(acquired);
            const raw = localStorage.getItem(key);
            if (raw === null) { queue.delete(key); return null; }
            if (!sameJob(JSON.parse(raw), job)) { conflicts.add(key); return null; }
          }
          // Another tab may have installed an overload deadline while this
          // tab was checking the journal or entering the browser lock.
          if (!mockRanking) {
            const due = await legacyDue(run.mode);
            if (due > Date.now()) {
              scheduleRetry(due - Date.now());
              return null;
            }
          }
          const receipt = await sendStart(run);
          // Only the documented acknowledgement may release the durable start
          // or allow its result to advance. An unexpected 2xx body is retryable.
          if (receipt !== 'accepted' && receipt !== 'duplicate') throw new Error('Unconfirmed ranking start');
        }
        await remove(key);
        return null;
      }

      const startKey = queuePrefix + 'start:' + run.id;
      if (queue.has(startKey)) {
        await sync(startKey);
        if (queue.has(startKey)) return null;
      }
      if (run.batch === true && !mockRanking) {
        const sender = batch(run.mode);
        let status = await sender.getStatus(run.id);
        if (!status.known) {
          await sender.append(run.id, run.startedAt, run.name);
          status = await sender.getStatus(run.id);
        }
        if (status.rejected) {
          awaitingBatchStart.delete(key);
          // Keep the result locally without posting a score for a rejected start.
          return null;
        }
        if (!status.accepted) {
          awaitingBatchStart.add(key);
          return null;
        }
        awaitingBatchStart.delete(key);
      }
      if (!mockRanking && globalThis.navigator?.onLine === false) return null;
      const payload = { p_run_id: run.id, p_score: job.score };
      const row = firstRow(job.metrics
        ? await rpc('ikagetto_fishing_finish_v2', {
          ...payload,
          p_length_meters: job.metrics.length_meters,
          p_weight_kg: job.metrics.weight_kg,
          p_elapsed_ms: job.metrics.elapsed_ms,
        })
        : await rpc('ikagetto_finish_v1', payload));
      return { rank: row.rank == null ? null : count(row.rank), play_count: count(row.play_count) };
    } catch (error) {
      if (error.permanent) await remove(key);
      else if (job.operation === 'start' && job.run.batch !== true && Number.isSafeInteger(error.retryAt) && error.retryAt > Date.now()) {
        const due = await deferLegacy(job.run.mode, error.retryAt);
        scheduleRetry(Math.max(0,due-Date.now()));
      } else scheduleRetry();
      return null;
    }
  };

  const promise = operation().then(async result => {
    if (job.operation === 'finish' && result) {
      await remove(key);
      const state = runResults.get(job.run);
      if (state) {
        state.finished = result;
        const listeners = [...state.listeners];
        state.listeners.clear();
        for (const listener of listeners) {
          try { listener(result); } catch { /* UI handlers cannot affect the saved result. */ }
        }
      }
    }
    return result;
  }).finally(() => { if (temporaryPrimaryOwner) releaseOwnership(key); sending.delete(key); });
  sending.set(key, promise);
  return promise;
}

let retryTimer = null;
let retryScheduledAt = Infinity;

async function flushBatches(force = false) {
  if (mockRanking) return;
  // Some browser states throw on reading the factory itself. Re-check on
  // the next wake without changing legacy sender ownership or enabling V2.
  try { if (!globalThis.indexedDB) return; }
  catch { return; }
  if (!force) await restoreBackup();
  if ((await Promise.all([...modes].map(mode => batch(mode).flush(force)))).some(Boolean)) {
    if (!force) void flushQueue();
  } else if (!force && navigator.onLine !== false) {
    // Another tab may have advanced the shared IndexedDB cursor. Check only
    // results still waiting for their start, without issuing a new start.
    for (const key of awaitingBatchStart) void sync(key);
    for (const key of recovered) void sync(key);
  }
}

async function flushQueue() {
  restoreQueue();
  await restoreBackup();
  for (const key of queue.keys()) void sync(key);
}

function scheduleRetry(delay = 20000) {
  const target = Date.now() + delay;
  if (retryTimer != null && target >= retryScheduledAt) return;
  clearTimeout(retryTimer);
  retryScheduledAt = target;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryScheduledAt = Infinity;
    if (queue.size && navigator.onLine !== false) flushQueue();
  }, delay);
}

export function startRankingRun(mode, name = getPlayerName()) {
  if (!modes.has(mode) || !validName(name)) throw new TypeError('Invalid ranking run');
  const run = Object.freeze({ id: crypto.randomUUID(), mode, name,
    ...(enrollCountedStarts && !mockRanking ? { batch: true, startedAt: Date.now() } : {}),
  });
  void sync(remember({ operation: 'start', run }));
  return run;
}

export function finishRankingRun(run, score, catchResult) {
  if (!run || !validScore(score, run.mode)) return Promise.resolve(null);
  const metrics = run.mode === 'fishing' ? {
    length_meters: catchResult?.lengthMeters,
    weight_kg: catchResult?.weightKg,
    elapsed_ms: Math.round(catchResult?.elapsedTime * 1000),
  } : null;
  if (metrics && !validMetrics(metrics)) return Promise.resolve(null);
  const existing = runResults.get(run);
  if (existing && existing.score !== score) return Promise.resolve(null);
  if (existing?.finished) return Promise.resolve(existing.finished);

  const state = existing || { score, metrics, finished: null, listeners: new Set() };
  runResults.set(run, state);
  const key = remember({ operation: 'finish', run, score, metrics: state.metrics });
  const pending = sync(key);
  finishObservations.set(pending, state);
  return pending;
}

export function watchRankingFinish(pending, listener) {
  const state = finishObservations.get(pending);
  if (!state) return () => {};
  if (state.finished) {
    listener(state.finished);
    return () => {};
  }
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { flushQueue(); void flushBatches(); });
  window.addEventListener('pagehide', () => {
    recoverStartPrimary();
    // Keepalive sends begins only. The next active tab can resume saved scores.
    for (const key of ownership.keys()) if (!sending.has(key)) releaseOwnership(key);
    void flushBatches(true);
  });
  window.addEventListener('pageshow', () => { flushQueue(); void flushBatches(); });
  if (!mockRanking) setInterval(() => void flushBatches(), 5_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { flushQueue(); void flushBatches(); }
    else if (document.visibilityState === 'hidden') { recoverStartPrimary(); void flushBatches(true); }
  });
  queueMicrotask(() => { flushQueue(); void flushBatches(); });
}
