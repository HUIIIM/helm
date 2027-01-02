'use strict';
/* Subscriptions and the in-app inbox. Nothing leaves the app: a notification is a row the subscriber reads here.
 *
 * Four types, one channel each:
 *   search_feed   a saved question, rerun; notifies of matches not seen before
 *   object_watch  one object; notifies of any change to it or new event on it
 *   sharing       an object newly assigned to the subscriber: an `assigned_to` edge to their person object. The object
 *                 layer has no other way to share one
 *   rule_alert    a criterion of alerts.js is newly met
 * A notification stays until its owner archives it. It stores which object and why, never the object's text: the
 * text is read from the owner's view at the time of reading, so a lost permission hides it. Subscriptions are
 * evaluated when the owner refreshes, with the permissions the owner has then; there is no background job. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const M = require('./object-model');
const { HelmError, canonical, sha256, onlyKeys } = require('./util');
const { contractObject } = require('./gateway');
const { can } = require('./acl');
const { validateRule, evaluateRule } = require('./alerts');
const { retrieve, checkQuestion } = require('./query');
const { actionsFor } = require('./actions-catalog');

const SPEC = {
  search_feed: s => { onlyKeys(s, ['question'], 'spec'); checkQuestion(s.question); },
  object_watch: (s, view) => {
    onlyKeys(s, ['object_ref'], 'spec');
    /* A case is not watched: the same answer as for an object that is not there. */
    if (!M.isObjectId(s.object_ref) || !view.get(s.object_ref)) throw new HelmError(404, 'NO_TARGET', 'object not found');
  },
  sharing: s => onlyKeys(s, [], 'spec'),
  rule_alert: s => { onlyKeys(s, ['criterion', 'threshold', 'object_types', 'event_kinds'], 'spec'); validateRule({ rule_id: 'r', subscriber: 's', ...s }); }
};
const TYPES = Object.freeze(Object.keys(SPEC));

/* Pure: (subscription, {view, aiView, person}, now, state of the last run or null) -> { found: [{object_ref, reason, event_id?}], state }.
 * state.seen holds keys already notified, or, for a rule or an assignment, the keys that hold right now. */
function evaluateSubscription(sub, { view, aiView, person }, now, state) {
  const seen = new Set(state ? state.seen : []), found = [];
  const fresh = (key, item, notify = true) => { if (!seen.has(key)) { seen.add(key); if (notify) found.push(item); } };
  if (sub.type === 'search_feed') {
    /* The first run is the starting point: what the search already finds is not news. */
    /* That someone spoke about an object is for its watchers, not for a search. */
    for (const { d } of retrieve(sub.spec.question, aiView, now).matches) if (!d.event || d.event.kind !== 'communication') fresh(d.event ? 'e:' + d.event.event_id : 'o:' + d.object.id, { object_ref: d.object.id, reason: 'new_match', event_id: d.event ? d.event.event_id : null }, !!state);
  } else if (sub.type === 'object_watch') {
    const ref = sub.spec.object_ref, o = view.get(ref), version = o && 'v:' + sha256(canonical(contractObject(o)));
    if (!o) return { found, state: state || { seen: [] } };
    fresh(version, { object_ref: ref, reason: 'object_changed', event_id: null }, !!state);
    for (const e of view.events) if (e.object_refs.includes(ref)) fresh('e:' + e.event_id, { object_ref: ref, reason: 'new_event', event_id: e.event_id }, !!state && (view.traceOf(e.event_id) || {}).actor !== sub.subscriber);
    /* Only the latest version is kept, so a change back is a change too. */
    for (const k of seen) if (k.startsWith('v:') && k !== version) seen.delete(k);
  } else if (sub.type === 'sharing') {
    const held = view.objects.filter(o => o.edges.some(e => e.rel === 'assigned_to' && e.to === person));
    for (const o of held) fresh('o:' + o.id, { object_ref: o.id, reason: 'assigned', event_id: null });
    return { found, state: { seen: held.map(o => 'o:' + o.id) } };
  } else {
    /* A hit that ends and comes back is news again. */
    const hits = evaluateRule({ rule_id: sub.subscription_id, subscriber: sub.subscriber, ...sub.spec }, view, now).hits;
    for (const h of hits) fresh('o:' + h.object_ref, { object_ref: h.object_ref, reason: h.criterion, event_id: h.event_id });
    return { found, state: { seen: hits.map(h => 'o:' + h.object_ref) } };
  }
  return { found, state: { seen: [...seen] } };
}

function openInbox({ dir, now = () => Date.now() }) {
  const file = path.join(dir, 'inbox.json');
  fs.mkdirSync(dir, { recursive: true });
  const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { subscriptions: [], notifications: [] };
  const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 2)); fs.renameSync(file + '.tmp', file); };
  const mine = (list, key, id, by) => { const x = list.find(r => r[key] === id && r.subscriber === by); if (!x) throw new HelmError(404, 'NOT_FOUND', 'not found'); return x; };
  const publicSub = ({ state: _state, ...s }) => s;

  return {
    subscribe(input, by, view) {
      onlyKeys(input, ['type', 'spec'], 'body');
      if (!TYPES.includes(input.type)) throw new HelmError(400, 'BAD_TYPE', 'type must be one of ' + TYPES.join(', '));
      const spec = input.spec === undefined ? {} : input.spec;
      SPEC[input.type](spec, view);
      const s = { subscription_id: 'sub-' + crypto.randomUUID(), subscriber: by, type: input.type, spec, created_at: new Date(now()).toISOString(), state: null };
      db.subscriptions.push(s); save();
      return publicSub(s);
    },
    subscriptions: by => db.subscriptions.filter(s => s.subscriber === by).map(publicSub),
    unsubscribe(id, by) { db.subscriptions.splice(db.subscriptions.indexOf(mine(db.subscriptions, 'subscription_id', id, by)), 1); save(); return { removed: id }; },
    refresh(principal, views) {
      let added = 0; const skipped = [];
      for (const s of db.subscriptions.filter(x => x.subscriber === principal.id)) {
        if (s.type === 'search_feed' && !can(principal, 'ai')) { skipped.push({ subscription_id: s.subscription_id, reason: 'missing face grant: ai' }); continue; }
        if (s.type === 'sharing' && !M.isObjectId(principal.person_ref)) { skipped.push({ subscription_id: s.subscription_id, reason: 'no person object for this caller' }); continue; }
        const r = evaluateSubscription(s, { ...views, person: principal.person_ref }, now(), s.state);
        s.state = r.state;
        for (const f of r.found) { db.notifications.push({ notification_id: 'ntf-' + crypto.randomUUID(), subscriber: s.subscriber, subscription_id: s.subscription_id, channel: s.type, ...f, created_at: new Date(now()).toISOString(), archived_at: null }); added++; }
      }
      save();
      return { added, skipped };
    },
    /* Grouped by channel. Each row leads back to the object and names what can be done about it on the spot. */
    list(principal, view) {
      const channels = Object.fromEntries(TYPES.map(t => [t, []]));
      for (const n of db.notifications) {
        const o = n.subscriber === principal.id && !n.archived_at ? view.get(n.object_ref) : null;
        if (!o) continue;
        const e = n.event_id ? view.events.find(x => x.event_id === n.event_id) : null;
        channels[n.channel].push({
          notification_id: n.notification_id, subscription_id: n.subscription_id, object_ref: n.object_ref, display_name: o.display_name || null, state: o.state, reason: n.reason, event_id: n.event_id, event_summary: e && e.summary || null, created_at: n.created_at,
          open_url: '/api/objects/' + encodeURIComponent(o.id) + '/panel',
          actions: can(principal, 'actions') ? actionsFor(view, n.object_ref).actions.filter(a => a.available).map(a => a.kind) : []
        });
      }
      return { channels };
    },
    archive(id, by) { const n = mine(db.notifications, 'notification_id', id, by); if (!n.archived_at) { n.archived_at = new Date(now()).toISOString(); save(); } return { notification_id: id, archived_at: n.archived_at }; }
  };
}

module.exports = { TYPES, evaluateSubscription, openInbox };
