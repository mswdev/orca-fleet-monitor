// The panel <-> worker contract, declared once so the worker type-checks against it.
// The html panel (panel/*.mjs) follows the same names by hand.
import type { FleetSnapshot, FleetUpdate, ProcessList } from './model.ts'

export {}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    /** The whole fleet with its history. Counts as a heartbeat. */
    'fleet.snapshot': { input: { locale?: string } | undefined; output: FleetSnapshot }
    /** "A panel is open": keeps fast polling on for about 15 s more. */
    'fleet.heartbeat': { input: { locale?: string } | undefined; output: { ok: true; mode: 'fast' | 'slow'; seq: number } }
    /** "Retry connection" on an offline machine: read it now rather than after its back-off. */
    'fleet.retry': { input: { id: string }; output: { ok: boolean } }
    /** "Connect" on a machine that cannot run the plugin: reads it over SSH at this address from
     *  now on; an empty one stops that. `ok` is false for an address `ssh` could not be given.
     *  `trust` ("Trust and connect") is the key a person was shown, to be taken as that machine's. */
    'fleet.ssh': { input: { id: string; address: string; trust?: string }; output: { ok: boolean } }
    /** "Star on GitHub", pressed: stars this plugin's repository with the person's own `gh`.
     *  `starred` is false wherever that could not be done (the panel then opens the page). */
    'fleet.star': { output: { starred: boolean } }
    /** One machine's processes: this computer's whole list (read while asked), or a paired Mac's
     *  newest top list. Counts as a heartbeat. */
    'fleet.processes': { input: { id: string }; output: ProcessList }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    /** Posted after a poll changes anything, at most about once a second. */
    'fleet.update': FleetUpdate
  }
}
