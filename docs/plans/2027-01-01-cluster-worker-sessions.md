# Worker sessions on joined nodes

Keep a single foreground conversation. Explicit worker_start orders create independent,
non-forked DSH parts using the executing Bot's model, folder and permissions. Do not
revive legacy task_start, move an in-flight turn, or branch a hidden peer request.
Bound concurrency per owner. Keep local execution in bot.tasks with origin worker;
the hub keeps only pinned remote receipts. No session logs, plugins, or connector
credentials travel with an order.

A Main Bot may name an online joined Bot. Negotiate bot-worker/1 before sending
bot/action. Persist the worker id and home node before dispatch. Reconcile uncertain
delivery by inspecting that id, never by dispatching locally or on another node.
The node owns the session and revision. A worker question pauses until a matching
revision is answered. Only the initiating router wakes on a question or outcome;
the node must not also wake its foreground. Background delivery is a report, not
a user instruction or an automatic grant. Follow-up reminders use the existing
Bot routine store, not a second scheduler on the node.

Settings → Plugins retains existing links, adds a shared extension search, and
reuses the connector catalog, consent flows and read-only controls in place.

## Scope and checks

- In a Bot DM, use worker_start(title, goal, bot?) or worker_batch(tasks) for
  two to four independent orders. Each worker reports separately. worker_list
  and worker_inspect show the latest observed state. worker_send requires
  expected_revision and an active session; a settled order needs a new worker.
- Worker completion reports are on by default. watch(kind: watchdog, worker_id,
  staleAfterSec) adds a one-shot deadline, including while a node is offline.
  This is a reminder, not a timeout or failover. read_event returns the latest
  report for a retained worker; this is not a general external event ledger.
  come_back(at, prompt) requires a future timestamp with timezone.
- Upgrade AI Cluster on hub and node plus Cluster-Bot on both sides. Leave
  older nodes on the existing delegation path. The worker limit is four active
  local sessions per executing Bot and four remote orders per initiating Bot.
  Do not use a batch for edits to the same files: separate sessions do not
  create separate working trees.
- Run the normal smoke command with --workers-only after the web port to check
  parallel DSH execution, task-specific tool exposure and foreground delivery.
  test/node-tasks-e2e.test.js uses REMOTE_AGENT_REPO for the real AC frame handlers.
