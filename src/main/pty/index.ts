import * as nodePty from 'node-pty'
import { PtyManager } from './manager'

/** The app-wide PTY manager. */
export const ptyManager = new PtyManager(nodePty)
