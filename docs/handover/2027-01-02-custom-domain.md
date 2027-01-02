# Handover: open items after the move to helm.vertciti.com

Date: 2027-01-02. State of the code: `335f334` (shell v47).

Commit `32c4a1b` (2027-01-02 05:14:59 UTC) added `CNAME` with `helm.vertciti.com`. Every address under `https://huiiim.github.io/helm/` now answers 301 to the same path at `https://helm.vertciti.com/` (`/helm/sw.js` goes to `/sw.js`). For a browser this is a new origin. Two things depend on the origin and did not move with it.

| Item | What | Status |
|---|---|---|
| 35 | The hub allows the old origin only | open, needs the operator of the hub |
| 36 | Browser data is left at the old origin | open, needs each user on each device, or a migration that is still to be decided |

Nothing was changed for this record: no setting, no code, no stored data.

## Item 35: hub setting for the new address

### Setting

| | |
|---|---|
| Name | `HELM_HUB_ORIGIN` (environment variable of `hub/envelope-intake.js serve`) |
| Value needed | `https://helm.vertciti.com` |
| Value when not set | `https://huiiim.github.io` (`hub/envelope-intake.js`, function `serve`) |
| Takes effect | when the process is started again; it is read once at start |

Write the value exactly so: with `https://`, without a slash or path at the end. It is sent unchanged as `Access-Control-Allow-Origin`, which takes one origin. A list of two does not work, so the new value replaces the old one.

### Affected

- Sending messages about a queue item (`POST`) and reading their receipts (`GET`). Both use the one intake address and this one setting.
- `hub/envelope-intake.js` is the reference implementation. A production hub is deployed outside this repository. Its setting may have another name; the value it needs is the same. Whether a hub is running, and with which value, is not known from here.
- The same applies to the other servers the app reads, all outside this repository: the realtime stream, the short-code exchange, and the server of the snapshot file. Each has to allow `https://helm.vertciti.com`, unless it allows every origin. ADR-0002 §4.4 and §7 no. 3 ask for the old origin only on the stream and the exchange.

### What the user sees until it is set

The browser refuses the answers of the server. The app cannot tell this from a failed connection.

| Server that does not allow the new origin | Shown in the app |
|---|---|
| Short-code exchange | "Short-code exchange failed (…); not connected." New messages stay "Not delivered · stored locally". |
| Intake (`HELM_HUB_ORIGIN`) | Messages show "Delivery failed · will retry". They never reach the hub: the browser stops at the preflight. Receipts do not update, without a notice. |
| Realtime stream | The realtime channel does not connect. |
| Snapshot file | The snapshot does not load. |

Messages are kept on the device. After the setting is right they are sent again on the next connect with a short code, if the answer of the exchange grants `write:envelope`, or with the refresh button of the message thread while so connected. A message whose page was closed while it was being sent stays "Submitted · awaiting receipt" and is not sent again.

### Check after the change

```sh
curl -s -i -X OPTIONS -H 'Origin: https://helm.vertciti.com' -H 'Access-Control-Request-Method: POST' <intake address> | grep -i access-control-allow-origin
```

Expected: `Access-Control-Allow-Origin: https://helm.vertciti.com`.

### Texts that still name the old origin

They record a ruling, so they are left for its owner: `docs/adr/0002-realtime-channel-auth.md` §7 no. 3, `docs/contract/envelope.v1.md` §6, `hub/README.md`, and the default and comment in `hub/envelope-intake.js`. Outside the files, the homepage field of the GitHub repository names the old address too.

## Item 36: browser data left at the old address

### What is stranded

Browsers keep `localStorage` per origin. The data is not deleted; it stays in each browser under `https://huiiim.github.io`, and the app at the new address cannot read it. Only browsers that used the old address are affected.

| Key | Content | Can it be had again? |
|---|---|---|
| `helm.decisions.v1` | Decision log: approve, reject and withdraw with the written reasons | **No.** The app never sends it, so this is the only copy unless it was exported |
| `helm.envelopes.v1` | Messages to the hub with their full text and delivery state | Delivered ones are at the hub. **Ones not delivered exist only here and are not sent any more** |
| `fit.state.v1` | Plan entries and journal notes | **No**, only copy |
| `helm.history.v1` | Trend points, up to 240 generations | No; the trend starts again at the new address |
| `helm.graph.v1` | Graph arrangements made by dragging, the last 8 | Only by dragging again |
| `fit.snapshot.url` | Address of the snapshot | Enter it again in Settings |
| `helm.realtime.stream.url`, `helm.realtime.exchange.url`, `helm.realtime.intake.url` | The three hub addresses | Enter them again in Settings |
| `helm.envelope.seen.v1` | Which replies were read | No; old replies show as new once |
| `fit.snapshot.cache.v1` | Last snapshot, for use offline | Yes, with the next load |
| `helm.theme` | Dark or light | Choose it again |

Keys of the form `helm.decisions.v1.unreadable.<time>` and `helm.envelopes.v1.unreadable.<time>` can exist too: copies of a log that could not be read. Access tokens are not affected; they are never stored.

### What the user sees

The new address opens like a first visit: the demo company instead of the own snapshot, no journal entries, no trend, the default graph layout and the light theme. The decision log and the plan are not empty, but they show entries of the demo only (one decision, two plan entries), none of the user's own. There is no notice that data exists at the old address.

**An export made at the new address does not contain the old data.** It holds the demo decision and can be mistaken for a copy of the own log.

### How to get the data out

Use the browser and device that used the old address. **Do not clear the site data or the browsing data first**, and do not press "Clear all local data" in the app at the old address. Both delete data. Do this soon: a browser may remove data of sites that are not visited.

1. **Offline, in the app.** This works if the app was opened at the old address before, so that its offline copy is installed. Switch the device offline and open `https://huiiim.github.io/helm/`. The old app opens with its data. Go to Settings, "Decision log", "Export JSON file". The file holds the decision log and the messages. Before keeping it, check that it has the own entries. It does not hold the trend, the graph arrangements, the read marks or the `.unreadable.` copies; only way 2 gets those. Copy the addresses from Settings, and the plan and journal entries by hand.
2. **Online, with the developer tools** (computers only; phones have no console). `https://huiiim.github.io/` itself is not redirected (it answers 404) and has the same origin. Open it, open the console, and run:

   ```js
   copy(JSON.stringify(Object.fromEntries(Object.entries(localStorage)), null, 2))
   ```

   Chrome may ask to type `allow pasting` first. This puts every key on the clipboard. Save it as a private file: it contains decision reasons and message texts.

The app has no import. The exported file is an archive; the new address cannot read it in.

### Still to be decided

Whether the data is to be moved into the app at the new address. That needs new code: an import in the app, or a page at `https://huiiim.github.io/` that hands the data over. Neither exists.

## How this was checked

- Redirects, and the 404 at `https://huiiim.github.io/`: read from the live site on 2027-01-02.
- Item 35: the reference hub was started locally twice and asked with the new origin. Without the setting it answers `https://huiiim.github.io`, with it `https://helm.vertciti.com`. The messages shown in the app are from reading the code.
- Item 36: two local servers stood for the two addresses, in Chromium. Online the old address led to the new one and the data was not there. Offline the old app opened with its data and the export of the decision log worked. On a page of the old origin that is not redirected, all keys could be read.
- Not checked: the new address itself (not reachable from where this was written), a running hub, Safari, Firefox, phones, and the app installed on a home screen.
