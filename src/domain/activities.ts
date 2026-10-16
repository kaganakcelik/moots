/**
 * The fixed list of activities moots recognizes.
 *
 * Users answer the interests question in their own words ("i like to run",
 * "bball"). The AI maps what they say onto these ids, and matching then works
 * on exact ids, never on the AI's wording. Anything that maps to nothing is
 * stored as an "other" interest so we can see what to add next.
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
 * What a request is for: an activity from the list, or "other" for something
 * that is not on it, named by the request's `customActivity` ("a jam session").
 */
export type RequestActivity = ActivityId | 'other';

export const ACTIVITY_IDS = Object.keys(ACTIVITIES) as [ActivityId, ...ActivityId[]];

/**
 * The handful of examples shown in the interests question. Ordered by where we
 * most want density, since people tend to pick from what they are shown.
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

/** The examples in the interests question, e.g. "hoops, pickleball, soccer, ...". */
export function shortListText(): string {
  return SHORT_LIST.map(casualName).join(', ');
}
