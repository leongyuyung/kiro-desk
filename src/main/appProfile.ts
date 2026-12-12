import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

// Branding must not move the existing encrypted accounts, settings or backups.
// This module is loaded before store.ts creates electron-store.
const profile = join(app.getPath('appData'), 'kiro-account-lite')
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setName('Kiro Desk')
