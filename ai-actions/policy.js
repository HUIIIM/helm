'use strict';
/* Every threshold and closed set this module decides on, in one place.
 * PROVISIONAL marks a value the task did not define; it is a default of this line until the owner confirms it. */

const HOUR = 3600 * 1000;

module.exports = Object.freeze({
  /* The only fields a case-line object may show anywhere. PROVISIONAL: the brief says "four fields" without naming them. */
  CASE_FIELDS: Object.freeze(['object_ref', 'line', 'state', 'as_of']),
  CASE_LINE: 'case',

  /* Independent authorization bits, one per face. */
  FACES: Object.freeze(['overview', 'group', 'object', 'ai', 'actions']),

  STATES: Object.freeze(['open', 'in_progress', 'blocked', 'pending', 'done', 'healthy', 'degraded', 'down', 'unknown']),
  ACTIVE_STATES: Object.freeze(['open', 'in_progress', 'blocked']),
  FLEET_TYPE: 'fleet_unit',
  GROUP_TYPE: 'group',

  /* Strictly older than these is over age. PROVISIONAL hours. */
  STALLED_HOURS: 7 * 24,
  PENDING_HOURS: 3 * 24,
  /* At or above this is a hit (given: CF >= 2). */
  CF_MIN: 2,

  /* Share of the question's weight that an object must match before it counts as evidence. */
  QUERY_MIN_COVERAGE: 0.34,
  QUERY_MAX_CLAIMS: 5,

  NO_EVIDENCE: '无据',
  MISSING: '缺失',
  HOUR
});
