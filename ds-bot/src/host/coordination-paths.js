import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const COORDINATION_FILES = ['coordination.sqlite', 'work-scheduler.sqlite', 'legacy-coordination.sqlite']

// Preserve the published store at its original path for rollback. A previously
// installed upstream v3 store must also stay discoverable after switching forks.
export function coordinationPaths(home) {
  const [primary, scheduler, legacy] = COORDINATION_FILES.map(file => join(home, file))
  let usesLegacyPrimary = false
  if (existsSync(primary) && statSync(primary, { throwIfNoEntry: false })?.size > 0) {
    try {
      const db = new DatabaseSync(primary, { readOnly: true, timeout: 200 })
      try {
        const version = db.prepare('PRAGMA user_version').get().user_version
        // Early scheduler databases also used user_version=2. They own
        // 'works'; the legacy receipt journal never did. Do not silently
        // abandon their rows by initializing a second, empty scheduler.
        const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        usesLegacyPrimary = (version === 1 || version === 2 || (version === 0 && hasTable.get('meta') !== undefined))
          && hasTable.get('works') === undefined
      } finally {
        db.close()
      }
    } catch {
      // Keep an unreadable original away from the other schema's initialization.
      usesLegacyPrimary = true
    }
  }
  if (usesLegacyPrimary || (!existsSync(primary) && existsSync(scheduler))) {
    return { scheduler, legacy: primary, schedulerResults: 'scheduler-handoff-results', legacyResults: 'handoff-results' }
  }
  return { scheduler: primary, legacy, schedulerResults: 'handoff-results', legacyResults: 'legacy-handoff-results' }
}
