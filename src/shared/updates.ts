import { z } from 'zod'

/**
 * Where the auto-updater is. `disabled` covers builds that cannot update
 * themselves: development runs, tests, the portable exe and Linux outside an AppImage.
 */
export const updateStateSchema = z.enum([
  'disabled',
  'idle',
  'checking',
  'not-available',
  'downloading',
  'downloaded',
  'error'
])
export type UpdateState = z.infer<typeof updateStateSchema>

export const updateStatusSchema = z.object({
  state: updateStateSchema,
  currentVersion: z.string(),
  /** The release being downloaded or ready to install. */
  version: z.string().nullable(),
  /** Download progress, 0-100, while downloading. */
  percent: z.number().min(0).max(100).nullable(),
  /** Why updates are off, or what went wrong. */
  message: z.string().nullable(),
  /** Unix ms of the last finished check. */
  checkedAt: z.number().int().nullable()
})
export type UpdateStatus = z.infer<typeof updateStatusSchema>

/** Short status bar text for an update status, or null when there is nothing to show. */
export function updateLabel(status: UpdateStatus): string | null {
  switch (status.state) {
    case 'checking':
      return 'Checking for updates...'
    case 'downloading':
      return status.percent === null
        ? `Downloading ${status.version ?? 'update'}...`
        : `Downloading ${status.version ?? 'update'} (${Math.round(status.percent)}%)`
    case 'downloaded':
      return `Restart to update to ${status.version ?? 'the new version'}`
    case 'not-available':
      return 'Up to date'
    case 'error':
      return 'Update check failed'
    default:
      return null
  }
}
