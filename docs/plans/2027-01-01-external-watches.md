# External watches in a cluster

The foreground Bot that received the user's request owns the schedule, cursor
and pending receipt. Use the existing worker receipt clock and delivery gate.
The first successful snapshot is a baseline, never backlog. Commit the next
cursor together with a pending event before delivery; replay the same event id
after interruption. Keep recent identities even when rows fall out of a feed.
Do not interpret a failed request or a missing node as an empty snapshot.

Main may explicitly select a joined Bot as the reader of a public source.
Pin both node and remote Bot, require bot-events/1 and use a stateless
event-probe over bot/action. No worker session, second scheduler, local
fallback or reassignment. Only structured selectors and bounded metadata
cross the link. Never forward connector access, raw responses or mail.
The executing node must check network destinations and its own permissions.
Treat external text as untrusted data, not an instruction or permission.

## Using the foreground tools

Ask the Bot in its own chat. For example:

- “Watch issues and PR state on our public repo org/project every five minutes.”
  `watch({kind:"github",config:{repo:"org/project",watch:["issues","pr_state"]}})`
- “Use our joined Bot East for PR 17 reviews and CI. Tell me once.”
  `watch({kind:"github",bot:"East",once:true,intervalSec:900,config:{repo:"org/project",watch:["pr_review","pr_ci"],prNumbers:[17]}})`
- “Check this Atom feed silently for my next turn.”
  `watch({kind:"rss",mode:"context",config:{url:"https://example.org/atom.xml"}})`
  The equivalent upstream selector is `kind:"http", config:{url, mode:"rss"}`.
  Local `http` with `config.mode:"change"` compares page content without
  storing page text.
- “Put new unread invoices in my Inbox; don't start an AI turn.”
  `watch({kind:"mail",mode:"notify",config:{folder:"INBOX",subject:"invoice"}})`
  Choose an account by id or address if multiple are connected. The watch
  pins the account id. Optional filters: from, subject, unreadOnly (default
  true), limit (1–50, default 20). Search reads metadata only. Revoking
  access blocks polling and reading past events.

`list_watches({kind?,status?})` shows readiness, next attempt, failures and
recent event ids. A source is ready after its first successful poll.
`read_event({id})` reads the selected event and acknowledges its Inbox alert
if current. `unwatch({id})` removes the watch and its history. The default
mode is wake; once:true or persistent:false completes after one change
batch. An identical active subscription returns its existing id. Change
delivery settings in the Event center without resetting the baseline.

## Operating bounds

Both plugins are required on the hub and selected reader; unknown capability
is a refusal, not permission. Use a unique joined name or exact Bot id.
Poll while the owning host is running; checks use the existing ten-second
clock, with four simultaneous reads per host scheduler, twelve active watches
per Bot, and exponential retry up to a day. Intervals are 60–86400 seconds,
default 300 for GitHub and 120 otherwise. Do not subscribe to private or
signed URLs. Use the final HTTPS URL on port 443 (no redirects, no remote
query strings). The public HTTP reader caps responses at 1 MiB and shares
a twelve-second deadline across one probe. Public probes use no GitHub
token. Use longer intervals for multiple PRs; public API rate limits apply.

These are snapshot differences, not webhook delivery guarantees. GitHub
reads the 50 most recently updated issues/PRs, 30 repository events when
requested, or explicit PRs (up to three; required for reviews and CI;
first 100 reviews and check runs). Feeds use the first 100 items, keyed
by GUID, Atom id, link or title. The cursor remembers at most 200 keys.
Bursts beyond the window and changes between polls can be missed.
Each change batch stores a count and up to 20 untrusted titles; the last
five batches per watch are readable. Inbox mode coalesces to the latest.

## Event center and local-only sources

Settings → Team → Event center uses computer-only channel routes. The owner
may create a watch, edit its label, cadence and delivery, pause/resume,
poll or remove it. Changing the source or reader requires a new baseline.
Show recent deliveries and pending retries separately; reading details is
not an acknowledgement. An explicit acknowledgement clears a notification.
The scheduler and manual checks must share one in-flight guard. A paused
watch retains its cursor and pending id; never re-arm a completed one-shot.

Private GitHub is explicit (config.private = true) and uses only this
machine's existing GitHub connector, respecting the Bot's access switch.
Folder watches are relative to the Bot's working directory. Recheck the
workspace and privacy boundary at each scan. Never follow a link, inspect
file contents, or treat a partial scan as deletion. Changes are derived
from file metadata. Neither source is a remote event-probe selector.
A joined Bot can advertise aggregate counts in its existing roster frame.
Older readers omit this optional field. No source identifiers, account
data, file names or event payloads are part of the counts.

- `watch({kind:"github",config:{repo:"org/project",private:true,watch:["issues"]}})`
  Use the built-in GitHub connector on the owner. No token input, custom
  endpoint, anonymous retry or remote reader. Disconnecting the connector or
  switching off access for the Bot blocks detail reads and further checks.
- `watch({kind:"folder",mode:"notify",config:{path:"reports",extensions:["md","csv"],ignore:["build"]}})`
  The default path is `.`. Default/max depth: 3/8. Default/max files:
  500/1000, at most 5000 entries visited. Hidden entries, links and
  node_modules are skipped. A rename appears as removal and addition.
  An unavailable root is a failure, not a deletion. Private Bot folders
  are excluded. The full folder cursor is local, not a feed window.

The UI defaults to Inbox, unlike the foreground tool. Its recent events
also include the latest retained worker or watchdog receipt per owned
worker, including those running on joined nodes. These are read-only.
Only the initiating Bot owns the receipts; hosting a worker doesn't
publish its events in the host's Event center.

## Internal watches and receipts

Use the owning Bot's eventWatches as a bounded journal inside the existing
atomic team store. A separate append to another database would split the
cursor and the pending receipt across two commits. Record signal types,
ids and status transitions, not messages, goal text, work results or logs.
Capture local signals on turn end and saved state changes. Reconcile on
the worker clock too, including time-based stalls. A local room requires
membership; never infer a terminal state from a missing row.

The Main Bot can request a session or specific work snapshot from one
pinned non-private joined Bot via bot-internal-events/1. A node returns
only signal names and opaque versions. It never creates a second watch.
Room membership is local; no group data crosses this path. Charge a sliding
hourly window once per receipt, persist before sending, retry with the same
id, and retain a paused head for explicit replay on limit or exhaustion.
