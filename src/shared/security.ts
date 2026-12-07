import { z } from 'zod'

/**
 * Master password state, as the renderer sees it. Keys and passwords never
 * leave the main process; the renderer only sends passwords in.
 *
 * - none: no master password (plain database, passwords in the OS keyring)
 * - locked: the library is encrypted and closed
 * - unlocked: the library is encrypted and open
 */
export const securityStatusSchema = z.object({
  state: z.enum(['none', 'locked', 'unlocked']),
  /** The key is kept in the OS keyring, so the app opens without asking. */
  remembered: z.boolean(),
  /** An OS keyring is available for "Remember on this device". */
  canRemember: z.boolean(),
  /** Lock after this many idle minutes; 0 = never. */
  autoLockMinutes: z.number().int().min(0),
  /** Lock when the computer sleeps or the screen locks. */
  lockOnSleep: z.boolean()
})
export type SecurityStatus = z.infer<typeof securityStatusSchema>

export const AUTO_LOCK_CHOICES = [0, 5, 15, 30, 60, 240] as const

export const securitySettingsSchema = z.object({
  autoLockMinutes: z
    .number()
    .int()
    .refine((n) => (AUTO_LOCK_CHOICES as readonly number[]).includes(n)),
  lockOnSleep: z.boolean()
})
export type SecuritySettings = z.infer<typeof securitySettingsSchema>

export const passwordSchema = z.string().min(1).max(1024)
