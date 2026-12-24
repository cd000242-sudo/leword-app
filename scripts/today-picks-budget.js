/**
 * Shares one round's time between the topics that are still left.
 *
 * Why: a round counts about 8,600 keywords at roughly one second each. The topics run in a fixed
 * order, so the last one was always the one that got cut, and a round without all 32 topics is not
 * published at all (2026-12-22 ~ 12-24: six rounds measured 31 topics and published nothing).
 *
 * - A topic may use up to `stretch` times the even share, so big topics still search deeper.
 * - Every later topic keeps `reserveMs`, enough to measure a full list of its own.
 * - The share never ends a topic that has not measured `keep` keywords yet: a short list blocks publishing.
 * - `graceMinutes` after the round's own end everything stops, even short topics. Only a source that
 *   answers nothing gets there; the caller then republishes from values it has already measured.
 */
const MINUTE = 60000;

function createTimeBudget({ minutes = 0, topics = 1, keep = 100, now = Date.now, msPerCount = 1100, stretch = 1.6, graceMinutes = 10 } = {}) {
  const limited = Number.isFinite(minutes) && minutes > 0;
  const endsAt = limited ? now() + minutes * MINUTE : Infinity;
  const reserveMs = keep * msPerCount;
  let left = topics;
  let startedAt = 0;
  let shareMs = Infinity;
  let cut = 0;
  let cutThisTopic = false;
  return {
    /** Call once at the start of each topic, also for topics that turn out to need no measuring. */
    startTopic() {
      startedAt = now();
      cutThisTopic = false;
      if (limited) {
        const remaining = Math.max(0, endsAt - startedAt);
        shareMs = Math.max(0, Math.min((stretch * remaining) / Math.max(1, left), remaining - reserveMs * Math.max(0, left - 1)));
      }
      left = Math.max(0, left - 1);
    },
    /** True when this topic should stop measuring. `part` (0~1) lets an early stage leave time for a later one. */
    spent(measured, part = 1) {
      if (!limited) return false;
      const overdue = now() >= endsAt + graceMinutes * MINUTE;
      if (!overdue && (measured < keep || now() - startedAt < shareMs * part)) return false;
      if (!cutThisTopic) { cutThisTopic = true; cut += 1; }
      return true;
    },
    cutTopics: () => cut,
  };
}

module.exports = { createTimeBudget };
