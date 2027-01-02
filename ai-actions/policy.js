'use strict';
/* Every threshold and closed set this module decides on, in one place.
 * Values of HELM-SUP-006 are quoted by section, as relayed; the contract text itself is not in this repository.
 * PROVISIONAL marks a value nobody defined; it is a default of this line until the owner confirms it. */

/* Types, states and fields are the object layer's: see object-model.js. */
const HOUR = 3600 * 1000;

module.exports = Object.freeze({
  /* HELM-SUP-006 section 5: the only event kind of a case, without a summary. */
  CASE_EVENT_KIND: 'state_change',

  /* Independent authorization bits, one per face. */
  FACES: Object.freeze(['overview', 'group', 'object', 'ai', 'actions']),

  /* HELM-SUP-006 section 4: default freshness per segment, used when the source does not declare its own.
   * This is how old a READING may be. It says nothing about how long work may stand still (next block). */
  SEGMENTS: Object.freeze({ fleet: Object.freeze({ class: 'status', max_age_seconds: 3600 }), tracked: Object.freeze({ class: 'tracked', max_age_seconds: 21600 }), directory: Object.freeze({ class: 'directory', max_age_seconds: 86400 }) }),

  /* HELM-SUP-006 section 3, strictly longer than: silence of a face with a rhythm (cron delivery or patrol baseline),
   * and of one without. */
  STALLED_RHYTHM_HOURS: 72,
  STALLED_HOURS: 14 * 24,
  /* consecutive_failures at which an object is errored (section 3), and the default of the CF alert rule (the brief). */
  ERRORED_CF: 1,
  ALERT_CF: 2,

  /* Share of the question's weight that an object must match before it counts as evidence. */
  QUERY_MIN_COVERAGE: 0.34,
  QUERY_MAX_CLAIMS: 5,

  NO_EVIDENCE: '无据',
  MISSING: '缺失',
  HOUR
});
