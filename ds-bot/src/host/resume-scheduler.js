// Keep the standalone entry point on the same recovery implementation as
// the plugin. Running an older recovery pass risks re-delivering settled work.
export { install } from './resume.js'
