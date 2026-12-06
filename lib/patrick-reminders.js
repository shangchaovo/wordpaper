'use strict';

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function normalizeTime(raw) {
  const s = String(raw || '').trim();
  const m = TIME_RE.exec(s);
  if (!m) return '';
  return pad2(Number(m[1])) + ':' + m[2];
}

function normalizeReminders(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length && out.length < 30; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text || '').trim().slice(0, 80);
    if (!text) continue;
    out.push({
      id: String(item.id || `r-${i}-${text}`).slice(0, 80),
      text,
      time: normalizeTime(item.time),
      done: Boolean(item.done),
    });
  }
  return out;
}

function parseReminderTime(timeStr, nowMs) {
  const norm = normalizeTime(timeStr);
  if (!norm) return null;
  const parts = norm.split(':');
  const d = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
  d.setHours(Number(parts[0]), Number(parts[1]), 0, 0);
  return d.getTime();
}

function formatCountdown(ms) {
  const diff = Math.max(0, Number(ms) || 0);
  const mins = Math.ceil(diff / 60000);
  if (mins <= 1) return '不到 1 分钟';
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

function formatOverdue(ms) {
  const mins = Math.floor(Math.max(0, Number(ms) || 0) / 60000);
  if (mins < 1) return '刚刚到点';
  if (mins < 60) return `已过 ${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `已过 ${h} 小时 ${m} 分` : `已过 ${h} 小时`;
}

function summarizeReminders(list, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const normalized = normalizeReminders(list);
  const due = [];
  const upcoming = [];
  const untimed = [];

  for (const r of normalized) {
    if (r.done) continue;
    const at = parseReminderTime(r.time, now);
    if (at === null) {
      untimed.push({ id: r.id, text: r.text, time: '' });
    } else if (at <= now) {
      const overdueMs = now - at;
      due.push({
        id: r.id,
        text: r.text,
        time: r.time,
        at,
        overdueMs,
        note: formatOverdue(overdueMs),
      });
    } else {
      const dueInMs = at - now;
      upcoming.push({
        id: r.id,
        text: r.text,
        time: r.time,
        at,
        dueInMs,
        countdownText: formatCountdown(dueInMs),
      });
    }
  }

  due.sort((a, b) => b.at - a.at);
  upcoming.sort((a, b) => a.at - b.at);
  return { due, upcoming, untimed };
}

function collectDueAlerts(list, nowMs, seenMap, dateKeyStr, windowMs = 15 * 60 * 1000) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const day = String(dateKeyStr || '');
  const prevSeen = seenMap && typeof seenMap === 'object' ? seenMap : {};
  const nextSeen = {};
  for (const [k, v] of Object.entries(prevSeen)) {
    if (!day || k.startsWith(day + ':')) nextSeen[k] = v;
  }

  const normalized = normalizeReminders(list);
  const alerts = [];
  for (const r of normalized) {
    if (r.done || !r.time) continue;
    const at = parseReminderTime(r.time, now);
    if (at === null) continue;
    const elapsed = now - at;
    if (elapsed < 0 || elapsed > windowMs) continue;
    const key = `${day}:${r.id}:${r.time}`;
    if (nextSeen[key]) continue;
    nextSeen[key] = now;
    alerts.push({
      key,
      id: r.id,
      text: r.text,
      time: r.time,
      at,
      elapsedMs: elapsed,
      note: formatOverdue(elapsed),
    });
  }
  alerts.sort((a, b) => a.at - b.at);
  return { alerts, nextSeen };
}

module.exports = {
  normalizeTime,
  normalizeReminders,
  parseReminderTime,
  formatCountdown,
  formatOverdue,
  summarizeReminders,
  collectDueAlerts,
};
