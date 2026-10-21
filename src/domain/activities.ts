/**
 * The fixed list of activities moots recognizes, and the four broad interest
 * categories they fall under.
 *
 * Requests are specific ("hoops at greg"): the AI maps what someone asks for
 * onto these ids. Interests are broad: at signup people tap categories in a
 * poll (sports, hanging out, studying, other), and matching asks which
 * category a request's activity is in. Typed interests that fit no activity
 * are kept as "other" labels so off-list requests can still find people.
 *
 * To add an activity, add one entry here. Nothing else needs to change: the
 * agent's tool schema and prompt are generated from this list.
 */

export const ACTIVITIES = {
  // Court and field
  basketball: { label: 'basketball', casual: 'hoops' },
  pickleball: { label: 'pickleball', casual: 'pickleball' },
  tennis: { label: 'tennis', casual: 'tennis' },
  volleyball: { label: 'volleyball', casual: 'volleyball' },
  sand_volleyball: { label: 'sand volleyball', casual: 'sand volleyball' },
  soccer: { label: 'soccer', casual: 'soccer' },
  flag_football: { label: 'flag football', casual: 'flag football' },
  ultimate_frisbee: { label: 'ultimate frisbee', casual: 'ultimate' },
  spikeball: { label: 'spikeball', casual: 'spikeball' },
  badminton: { label: 'badminton', casual: 'badminton' },
  table_tennis: { label: 'table tennis', casual: 'ping pong' },
  racquetball: { label: 'racquetball', casual: 'racquetball' },
  softball: { label: 'softball', casual: 'softball' },
  // Fitness
  gym: { label: 'gym / lifting', casual: 'the gym' },
  running: { label: 'running', casual: 'a run' },
  climbing: { label: 'climbing', casual: 'climbing' },
  swimming: { label: 'swimming', casual: 'a swim' },
  cycling: { label: 'cycling', casual: 'a ride' },
  yoga: { label: 'yoga', casual: 'yoga' },
  martial_arts: { label: 'martial arts', casual: 'martial arts' },
  dance: { label: 'dance', casual: 'dancing' },
  // Outdoors
  hiking: { label: 'hiking', casual: 'a hike' },
  golf: { label: 'golf', casual: 'golf' },
  disc_golf: { label: 'disc golf', casual: 'disc golf' },
  paddling: { label: 'kayaking / paddleboarding', casual: 'paddling' },
  skating: { label: 'skating', casual: 'skating' },
  // Social
  studying: { label: 'studying', casual: 'a study session' },
  food: { label: 'getting food', casual: 'food' },
  coffee: { label: 'coffee', casual: 'coffee' },
  board_games: { label: 'board games', casual: 'board games' },
  chess: { label: 'chess', casual: 'chess' },
  video_games: { label: 'video games', casual: 'gaming' },
  poker: { label: 'poker', casual: 'poker' },
  live_music: { label: 'live music', casual: 'live music' },
  watching_sports: { label: 'watching sports', casual: 'watching the game' },
} as const satisfies Record<string, { label: string; casual: string }>;

export type ActivityId = keyof typeof ACTIVITIES;

/**
 * What people pick at signup, and all that is stored as their interests. Kept
 * broad on purpose: one tap in a poll instead of naming sports one by one.
 */
export const INTEREST_CATEGORIES = {
  sports: { label: 'sports' },
  hanging_out: { label: 'hanging out' },
  studying: { label: 'studying' },
  other: { label: 'other' },
} as const satisfies Record<string, { label: string }>;

export type InterestCategory = keyof typeof INTEREST_CATEGORIES;

export const INTEREST_CATEGORY_IDS = Object.keys(INTEREST_CATEGORIES) as [
  InterestCategory,
  ...InterestCategory[],
];

/** Which category each activity is in. Every activity has one. */
const ACTIVITY_CATEGORY: Record<ActivityId, InterestCategory> = {
  basketball: 'sports',
  pickleball: 'sports',
  tennis: 'sports',
  volleyball: 'sports',
  sand_volleyball: 'sports',
  soccer: 'sports',
  flag_football: 'sports',
  ultimate_frisbee: 'sports',
  spikeball: 'sports',
  badminton: 'sports',
  table_tennis: 'sports',
  racquetball: 'sports',
  softball: 'sports',
  gym: 'sports',
  running: 'sports',
  climbing: 'sports',
  swimming: 'sports',
  cycling: 'sports',
  yoga: 'sports',
  martial_arts: 'sports',
  dance: 'sports',
  hiking: 'sports',
  golf: 'sports',
  disc_golf: 'sports',
  paddling: 'sports',
  skating: 'sports',
  studying: 'studying',
  food: 'hanging_out',
  coffee: 'hanging_out',
  board_games: 'hanging_out',
  chess: 'hanging_out',
  video_games: 'hanging_out',
  poker: 'hanging_out',
  live_music: 'hanging_out',
  watching_sports: 'hanging_out',
};

/** The category a request's activity counts as, for matching. Off-list is "other". */
export function categoryOf(activity: RequestActivity): InterestCategory {
  return activity === 'other' ? 'other' : ACTIVITY_CATEGORY[activity];
}

/** The category a poll option names, by its label ("hanging out"), if any. */
export function categoryFromLabel(label: string): InterestCategory | null {
  const wanted = label.trim().toLowerCase();
  return INTEREST_CATEGORY_IDS.find((c) => INTEREST_CATEGORIES[c].label === wanted) ?? null;
}

/**
 * What a request is for: an activity from the list, or "other" for something
 * that is not on it, named by the request's `customActivity` ("a jam session").
 */
export type RequestActivity = ActivityId | 'other';

export const ACTIVITY_IDS = Object.keys(ACTIVITIES) as [ActivityId, ...ActivityId[]];

/**
 * A handful of activities used as examples when the AI explains what moots is
 * for. Ordered by where we most want density.
 */
export const SHORT_LIST: readonly ActivityId[] = [
  'basketball',
  'pickleball',
  'soccer',
  'gym',
  'running',
  'food',
];

export function isActivityId(value: string): value is ActivityId {
  return Object.hasOwn(ACTIVITIES, value);
}

/** The word used for an activity inside a text, e.g. "hoops" for basketball. */
export function casualName(id: ActivityId): string {
  return ACTIVITIES[id].casual;
}

/**
 * Activities that can name a specific event, and how the event reads inside a
 * text. Only watching sports for now: "watching the texas vs ou game".
 */
const EVENT_PHRASES: Partial<Record<ActivityId, (event: string) => string>> = {
  watching_sports: (event) => `watching the ${event}`,
};

/** True if requests for this activity can carry a specific event name. */
export function takesEvent(id: RequestActivity): boolean {
  return id in EVENT_PHRASES;
}

/**
 * How a request's activity reads inside a text: the casual name, the specific
 * event when there is one ("watching the texas vs ou game"), or the name of an
 * off-list activity ("a jam session").
 */
export function activityPhrase(
  id: RequestActivity,
  event: string | null,
  customActivity: string | null = null,
): string {
  if (id === 'other') return customActivity ?? 'something';
  const phrase = EVENT_PHRASES[id];
  return event && phrase ? phrase(event.replace(/^the\s+/i, '')) : casualName(id);
}

/** A few example activities, e.g. "hoops, pickleball, soccer, ...". */
export function shortListText(): string {
  return SHORT_LIST.map(casualName).join(', ');
}
