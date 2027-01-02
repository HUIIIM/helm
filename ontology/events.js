/* Timeline functions over validated event records {event_id, at, kind, object_refs[], summary?}. Pure. */
'use strict';
const { makeId } = require('./model');
const { isDateTime } = require('./validate');

function bound(name, v) {
  if (v === undefined || v === null) return null;
  if (!isDateTime(v)) throw new RangeError(name + ' must be a date-time with an offset');
  return Date.parse(v);
}

const byObject = (events, id) => events.filter(e => e.object_refs.includes(id));

/* Half-open period [from, to): adjacent periods never count an event twice. Either end may be left out. */
function byPeriod(events, { from, to } = {}) {
  const lo = bound('from', from), hi = bound('to', to);
  if (lo !== null && hi !== null && lo > hi) throw new RangeError('from must not be later than to');
  return events.filter(e => {
    const t = Date.parse(e.at);
    return (lo === null || t >= lo) && (hi === null || t < hi);
  });
}

/* Newest first; equal instants are ordered by id so the output is stable. */
const timeline = events => events.slice().sort((a, b) =>
  Date.parse(b.at) - Date.parse(a.at) || (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0));

/* An event as one of the seven object types. Its refs become `references` edges. */
function toObject(event, source) {
  const o = {
    id: event.event_id, type: 'event', state: 'recorded', source, at: event.at, kind: event.kind,
    edges: [...new Set(event.object_refs)].map(to => ({ rel: 'references', to })),
  };
  if (event.summary !== undefined) o.summary = event.summary;
  return o;
}

/* A thread record as a communication event. Its id follows from the thread id, so a rebuild yields the same event.
 * The body stays in the record: envelope.v1 §4 keeps the original words out of every read projection. */
const fromThread = thread => ({
  event_id: makeId('event', thread.thread_id.replace(':', '-')),
  at: thread.created_at, kind: 'communication', object_refs: [thread.object_ref],
});

/* One stream: recorded events plus one per thread record, unless the source already sent that event. */
function withThreads(events, threads) {
  const known = new Set(events.map(e => e.event_id));
  return [...events, ...threads.map(fromThread).filter(e => !known.has(e.event_id))];
}

module.exports = { fromThread, withThreads, byObject, byPeriod, timeline, toObject };
