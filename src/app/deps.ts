/**
 * The bundle of dependencies every use case receives.
 *
 * Use cases are plain functions of `(deps, ...arguments)`. Nothing in the
 * application layer reaches for a global or constructs its own client, which
 * is what lets the same code run against Photon and Supabase in production and
 * against fakes and an in-process database in tests.
 */
import type { Settings } from '../config/constants.js';
import type { Agent, Clock, EmailSender, Logger, Messaging, Moderator } from '../ports/services.js';
import type { Store } from '../ports/store.js';

export interface Deps {
  store: Store;
  messaging: Messaging;
  email: EmailSender;
  agent: Agent;
  /** Checks user-typed text before other users see it. */
  moderator: Moderator;
  clock: Clock;
  log: Logger;
  settings: Settings;
  /** Public address of this server, used to build verification links. */
  publicBaseUrl: string;
  /** Terms link sent once at the end of onboarding, if configured. */
  tosUrl: string | null;
}
