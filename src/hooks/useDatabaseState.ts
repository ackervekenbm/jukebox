// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useSyncExternalStore } from 'react'
import { getDatabaseState, subscribeDatabaseState, type DatabaseState } from '../db/database'

/** Whether another tab is holding up (or has replaced) this tab's database. */
export function useDatabaseState(): DatabaseState {
  return useSyncExternalStore(subscribeDatabaseState, getDatabaseState)
}
