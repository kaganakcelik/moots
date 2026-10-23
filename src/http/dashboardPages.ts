/**
 * The admin dashboard's HTML: users, one user's conversation, requests, the
 * live feed and flags.
 *
 * Nearly everything shown here was typed by users (names, texts, places), so
 * the `html` template escapes every value by default; only markup built by
 * `html` itself passes through unescaped. Pages are plain server-rendered
 * HTML with one inline stylesheet and no scripts, which also lets the
 * content security policy forbid scripts outright.
 */
import type { FlagGroup, Overview, UserDetail } from '../app/dashboard.js';
import { ONBOARDING_STEPS } from '../app/dashboard.js';
import { activityPhrase } from '../domain/activities.js';
import { isRestricted } from '../domain/restriction.js';
import type { Message, MeetupRequest, OnboardingStep } from '../domain/types.js';
import type { AdminMessageRow, AdminRequestRow, AdminUserRow } from '../ports/store.js';

/** Markup that is already safe, as produced by `html`. */
class Safe {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

type Value = Safe | string | number | boolean | null | undefined | Value[];

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes text for use in HTML content or a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

function render(value: Value): string {
  if (value instanceof Safe) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(String(value));
}

/** Builds markup, escaping every interpolated value that is not itself from `html`. */
function html(strings: TemplateStringsArray, ...values: Value[]): Safe {
  let out = strings[0]!;
  values.forEach((value, i) => (out += render(value) + strings[i + 1]!));
  return new Safe(out);
}

/** What every page needs to show times the way the team reads them. */
export interface PageContext {
  now: Date;
  timeZone: string;
}

const STEP_LABELS: Record<OnboardingStep, string> = {
  awaiting_name: 'needs name',
  awaiting_gender: 'needs gender',
  awaiting_gender_preference: 'needs preference',
  awaiting_interests: 'needs interests',
  active: 'active',
};

function when(date: Date | null, ctx: PageContext): string {
  if (!date) return '—';
  const days = Math.abs(ctx.now.getTime() - date.getTime()) / 86_400_000;
  const options: Intl.DateTimeFormatOptions =
    days < 6
      ? { weekday: 'short', hour: 'numeric', minute: '2-digit' }
      : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: ctx.timeZone })
    .format(date)
    .replace(' AM', 'am')
    .replace(' PM', 'pm');
}

function ago(date: Date | null, ctx: PageContext): string {
  if (!date) return '—';
  const minutes = Math.round((ctx.now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const userLink = (id: string, name: string | null, phone?: string) =>
  html`<a href="/admin/users/${encodeURIComponent(id)}">${name ?? phone ?? 'no name yet'}</a>`;

const badge = (text: string, tone: string) => html`<span class="badge ${tone}">${text}</span>`;

/** "restricted" when the team has paused this user right now. */
function restrictedBadge(user: { restrictedUntil: Date | null }, ctx: PageContext): Safe | '' {
  return isRestricted(user, ctx.now) ? html` ${badge('restricted', 'bad')}` : '';
}

/** Lift the restriction, or set one; only the team ever sees this. */
function restrictionPanel(u: UserDetail['user'], ctx: PageContext): Safe {
  if (isRestricted(u, ctx.now)) {
    const until =
      u.restrictedUntil!.getUTCFullYear() - ctx.now.getUTCFullYear() > 50
        ? 'until lifted'
        : `until ${when(u.restrictedUntil, ctx)}`;
    return html`<form class="panel restrict" method="post" action="/admin/users/${u.id}/unrestrict">
      <span>Restricted ${until}${u.restrictedReason ? ` · ${u.restrictedReason}` : ''}</span>
      <button>Lift restriction</button>
    </form>`;
  }
  return html`<form class="panel restrict" method="post" action="/admin/users/${u.id}/restrict">
    <select name="days" aria-label="How long">
      <option value="1">1 day</option>
      <option value="7">7 days</option>
      <option value="30">30 days</option>
      <option value="indefinite">until lifted</option>
    </select>
    <input name="reason" maxlength="200" placeholder="reason (only the team sees this)" />
    <button class="danger">Restrict</button>
  </form>`;
}

function stepBadge(step: OnboardingStep): Safe {
  return badge(STEP_LABELS[step], step === 'active' ? 'good' : 'warn');
}

function statusBadge(status: MeetupRequest['status']): Safe {
  const tone = {
    open: 'info',
    filled: 'good',
    partial: 'good',
    unfilled: 'bad',
    cancelled: 'muted',
  };
  return badge(status, tone[status]);
}

const INVITE_LABELS = { sent: 'no answer yet', accepted: 'yes', declined: 'no', missed: 'missed' };
const INVITE_TONES = { sent: 'muted', accepted: 'good', declined: 'bad', missed: 'muted' };

const STYLE = `
:root {
  --bg: #f6f7f9; --panel: #ffffff; --text: #16181d; --muted: #646b78; --line: #e3e6eb;
  --accent: #2563eb; --bubble-in: #e9ebef; --bubble-out: #2563eb; --bubble-out-text: #ffffff;
  --bubble-admin: #b45309;
  --good-bg: #dcfce7; --good: #166534; --warn-bg: #fef3c7; --warn: #92400e;
  --bad-bg: #fee2e2; --bad: #991b1b; --info-bg: #dbeafe; --info: #1e40af; --muted-bg: #eef0f3;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1115; --panel: #171a21; --text: #e8eaee; --muted: #9aa1ad; --line: #2a2f39;
    --accent: #6ea0ff; --bubble-in: #262b35; --bubble-out: #2f6ae0; --bubble-out-text: #ffffff;
    --bubble-admin: #b45309;
    --good-bg: #12351f; --good: #86efac; --warn-bg: #3a2c0b; --warn: #fcd34d;
    --bad-bg: #3b1515; --bad: #fca5a5; --info-bg: #142a4d; --info: #93c5fd; --muted-bg: #232831;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
       font: 15px/1.45 -apple-system, system-ui, "Segoe UI", sans-serif; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
header { position: sticky; top: 0; z-index: 1; background: var(--panel); border-bottom: 1px solid var(--line); }
nav { max-width: 1100px; margin: 0 auto; padding: 10px 16px; display: flex; gap: 4px 18px;
      flex-wrap: wrap; align-items: center; }
nav .brand { font-weight: 700; color: var(--text); margin-right: 8px; }
nav a.on { color: var(--text); font-weight: 600; }
main { max-width: 1100px; margin: 0 auto; padding: 20px 16px 48px; }
h1 { font-size: 1.4rem; margin: 0 0 4px; }
h2 { font-size: 1.05rem; margin: 28px 0 10px; }
.sub { color: var(--muted); margin: 0 0 18px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.tile { padding: 12px 14px; }
.tile .n { font-size: 1.6rem; font-weight: 700; }
.tile .l { color: var(--muted); font-size: .85rem; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 600; }
tr:last-child td { border-bottom: 0; }
td.nowrap, .nowrap { white-space: nowrap; }
.muted { color: var(--muted); }
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: .78rem;
         font-weight: 600; white-space: nowrap; background: var(--muted-bg); color: var(--muted); }
.badge.good { background: var(--good-bg); color: var(--good); }
.badge.warn { background: var(--warn-bg); color: var(--warn); }
.badge.bad { background: var(--bad-bg); color: var(--bad); }
.badge.info { background: var(--info-bg); color: var(--info); }
.filters { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 14px; }
.filters a { padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel); }
.filters a.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.cards { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
.card { padding: 14px 16px; }
.card h3 { margin: 0 0 4px; font-size: 1rem; }
.card ul { list-style: none; margin: 10px 0 0; padding: 0; }
.card li { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0;
           border-top: 1px solid var(--line); }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; padding: 14px 16px; }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.restrict { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px 16px; }
.restrict select, .restrict input, .restrict button { font: inherit; color: var(--text);
  background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; }
.restrict input { flex: 1; min-width: 160px; }
.restrict button { cursor: pointer; }
.restrict button.danger { border-color: var(--bad); color: var(--bad); }
.chat { display: flex; flex-direction: column; gap: 6px; padding: 16px; }
.msg { max-width: min(78%, 560px); }
.msg.in { align-self: flex-start; }
.msg.out { align-self: flex-end; text-align: right; }
.bubble { display: inline-block; text-align: left; padding: 8px 12px; border-radius: 16px;
          white-space: pre-wrap; overflow-wrap: anywhere; }
.in .bubble { background: var(--bubble-in); border-bottom-left-radius: 4px; }
.out .bubble { background: var(--bubble-out); color: var(--bubble-out-text); border-bottom-right-radius: 4px; }
.out.admin .bubble { background: var(--bubble-admin); }
.meta { font-size: .75rem; color: var(--muted); margin: 2px 6px 6px; }
.feed td.body { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 260px; }
.dir { font-weight: 700; }
.empty { padding: 18px; color: var(--muted); }
.flag { padding: 10px 0; border-top: 1px solid var(--line); }
.flag:first-of-type { border-top: 0; }
.flag p { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
`;

type Section = 'overview' | 'users' | 'requests' | 'messages' | 'flags';

function layout(
  title: string,
  section: Section | null,
  body: Safe,
  options: { refreshSeconds?: number } = {},
): string {
  const tab = (href: string, label: string, key: Section) =>
    html`<a href="${href}" class="${section === key ? 'on' : ''}">${label}</a>`;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        ${options.refreshSeconds ? html`<meta http-equiv="refresh" content="${options.refreshSeconds}" />` : ''}
        <title>${title} · moots admin</title>
        <style>
          ${new Safe(STYLE)}
        </style>
      </head>
      <body>
        <header>
          <nav>
            <a class="brand" href="/admin">moots admin</a>
            ${tab('/admin', 'Overview', 'overview')} ${tab('/admin/users', 'Users', 'users')}
            ${tab('/admin/requests', 'Requests', 'requests')}
            ${tab('/admin/messages', 'Messages', 'messages')}
            ${tab('/admin/flags', 'Flags', 'flags')}
          </nav>
        </header>
        <main>${body}</main>
      </body>
    </html>`.value;
}

function messageRows(rows: AdminMessageRow[], ctx: PageContext): Safe {
  if (rows.length === 0) return html`<div class="empty">No texts yet.</div>`;
  return html`<div class="scroll">
    <table class="feed">
      <tr>
        <th>When</th>
        <th>Who</th>
        <th></th>
        <th>Kind</th>
        <th>Text</th>
      </tr>
      ${rows.map(
        (r) =>
          html`<tr>
            <td class="nowrap" title="${when(r.message.createdAt, ctx)}">
              ${ago(r.message.createdAt, ctx)}
            </td>
            <td class="nowrap">${userLink(r.message.userId, r.firstName, r.phone)}</td>
            <td
              class="dir nowrap"
              title="${r.message.direction === 'inbound' ? 'from them' : 'from moots'}"
            >
              ${r.message.direction === 'inbound' ? '→ moots' : 'moots →'}
            </td>
            <td class="nowrap muted">${r.message.kind}</td>
            <td class="body">${r.message.body}</td>
          </tr>`,
      )}
    </table>
  </div>`;
}

/** The front page: headline numbers, where people are in signup, the latest texts. */
export function overviewPage(o: Overview, ctx: PageContext): string {
  const { metrics: m } = o;
  const tile = (n: number, label: string, href?: string) =>
    html`<div class="panel tile">
      <div class="n">${href ? html`<a href="${href}">${n}</a>` : n}</div>
      <div class="l">${label}</div>
    </div>`;
  const closed = m.requests.filled + m.requests.partial + m.requests.unfilled;
  const fill = closed
    ? Math.round(((m.requests.filled + m.requests.partial) / closed) * 100)
    : null;
  return layout(
    'Overview',
    'overview',
    html`<h1>Overview</h1>
      <p class="sub">As of ${when(ctx.now, ctx)}</p>
      <div class="tiles">
        ${tile(m.users.total, 'users', '/admin/users')}
        ${tile(m.users.onboarded, 'fully signed up', '/admin/users?step=active')}
        ${tile(m.requests.open, 'open requests', '/admin/requests')}
        ${tile(m.openFlags, 'open flags', '/admin/flags')} ${tile(m.users.optedOut, 'opted out')}
        <div class="panel tile">
          <div class="n">${fill === null ? '—' : `${fill}%`}</div>
          <div class="l">fill rate (${closed} closed)</div>
        </div>
      </div>
      <h2>Where people are in signup</h2>
      <div class="tiles">
        ${ONBOARDING_STEPS.map((s) => tile(o.usersByStep[s], STEP_LABELS[s], `/admin/users?step=${s}`))}
      </div>
      <h2>Latest texts <a class="muted" href="/admin/messages">see all</a></h2>
      <div class="panel">${messageRows(o.recent, ctx)}</div>`,
  );
}

/** Every user, with a filter by signup step. */
export function usersPage(
  rows: AdminUserRow[],
  step: OnboardingStep | null,
  ctx: PageContext,
): string {
  const filter = (value: OnboardingStep | null, label: string) =>
    html`<a
      href="/admin/users${value ? `?step=${value}` : ''}"
      class="${step === value ? 'on' : ''}"
      >${label}</a
    >`;
  return layout(
    'Users',
    'users',
    html`<h1>Users</h1>
      <p class="sub">
        ${rows.length}
        ${rows.length === 1 ? 'person' : 'people'}${step ? ` ${STEP_LABELS[step]}` : ''}, newest
        first
      </p>
      <div class="filters">
        ${filter(null, 'all')}${ONBOARDING_STEPS.map((s) => filter(s, STEP_LABELS[s]))}
      </div>
      <div class="panel scroll">
        ${
          rows.length === 0
            ? html`<div class="empty">Nobody here.</div>`
            : html`<table>
                <tr>
                  <th>Name</th>
                  <th>Phone</th>
                  <th>Step</th>
                  <th>Interests</th>
                  <th>Texts</th>
                  <th>Last text</th>
                  <th>Joined</th>
                </tr>
                ${rows.map(
                  (r) =>
                    html`<tr>
                      <td class="nowrap">
                        ${userLink(r.user.id, r.user.firstName)}${r.user.optedOutAt ? html` ${badge('opted out', 'bad')}` : ''}${restrictedBadge(r.user, ctx)}
                      </td>
                      <td class="nowrap">${r.user.phone}</td>
                      <td>${stepBadge(r.user.onboardingStep)}</td>
                      <td>
                        ${r.interests.length ? r.interests.join(', ') : html`<span class="muted">—</span>`}
                      </td>
                      <td>${r.messageCount}</td>
                      <td class="nowrap">${ago(r.lastMessageAt, ctx)}</td>
                      <td class="nowrap">${when(r.user.createdAt, ctx)}</td>
                    </tr>`,
                )}
              </table>`
        }
      </div>`,
  );
}

function requestTitle(r: MeetupRequest): string {
  return activityPhrase(r.activity, r.event, r.customActivity);
}

function requestCard(row: AdminRequestRow, ctx: PageContext, showRequester = true): Safe {
  const r = row.request;
  const yes = row.invites.filter((i) => i.invite.status === 'accepted').length;
  return html`<div class="panel card">
    <h3>${requestTitle(r)} ${statusBadge(r.status)}</h3>
    <div class="muted">
      ${showRequester ? html`${userLink(r.requesterId, row.requesterFirstName)} · ` : ''}${when(r.startsAt, ctx)}
      · ${r.location}
    </div>
    <div class="muted">
      ${yes} of ${r.spots} ${r.spots === 1 ? 'spot' : 'spots'} taken · ${row.invites.length} invited
      · group chat ${r.groupChatId ? 'started' : 'not yet'}
    </div>
    ${r.note ? html`<div>“${r.note}”</div>` : ''}
    ${
      row.invites.length
        ? html`<ul>
            ${row.invites.map(
              (i) =>
                html`<li>
                  <span
                    >${userLink(i.invite.userId, i.firstName)}
                    <span class="muted"
                      >wave
                      ${i.invite.wave}${i.invite.matchedInterest ? '' : ', asked to try'}</span
                    ></span
                  >${badge(INVITE_LABELS[i.invite.status], INVITE_TONES[i.invite.status])}
                </li>`,
            )}
          </ul>`
        : html`<ul>
            <li class="muted">nobody invited yet</li>
          </ul>`
    }
  </div>`;
}

/** Open requests with who was invited and what each said, then recent closed ones. */
export function requestsPage(rows: AdminRequestRow[], ctx: PageContext): string {
  const open = rows.filter((r) => r.request.status === 'open');
  const closed = rows.filter((r) => r.request.status !== 'open');
  return layout(
    'Requests',
    'requests',
    html`<h1>Requests</h1>
      <p class="sub">${open.length} open · ${closed.length} closed in the last two days</p>
      <h2>Open</h2>
      ${open.length ? html`<div class="cards">${open.map((r) => requestCard(r, ctx))}</div>` : html`<div class="panel empty">No open requests.</div>`}
      <h2>Recently closed</h2>
      ${closed.length ? html`<div class="cards">${closed.map((r) => requestCard(r, ctx))}</div>` : html`<div class="panel empty">None.</div>`}`,
  );
}

/** The newest texts across everyone. Refreshes itself so it reads like a live feed. */
export function messagesPage(rows: AdminMessageRow[], ctx: PageContext): string {
  return layout(
    'Messages',
    'messages',
    html`<h1>Messages</h1>
      <p class="sub">Latest ${rows.length} texts, newest first. Refreshes every 15 seconds.</p>
      <div class="panel">${messageRows(rows, ctx)}</div>`,
    { refreshSeconds: 15 },
  );
}

function bubble(m: Message, ctx: PageContext): Safe {
  const side = m.direction === 'inbound' ? 'in' : 'out';
  const label = m.direction === 'inbound' ? '' : `${m.kind} · `;
  return html`<div class="msg ${side} ${m.kind}">
    <div class="bubble">${m.body}</div>
    <div class="meta">${label}${when(m.createdAt, ctx)}</div>
  </div>`;
}

/** One person: profile, their whole conversation with moots, requests, invites and flags. */
export function userPage(d: UserDetail, ctx: PageContext): string {
  const u = d.user;
  const interests = [...d.interests.categories, ...d.interests.other];
  const fact = (label: string, value: Value) =>
    html`<dt>${label}</dt>
      <dd>${value ?? '—'}</dd>`;
  return layout(
    u.firstName ?? u.phone,
    'users',
    html`<h1>
        ${u.firstName ?? 'No name yet'}
        ${stepBadge(u.onboardingStep)}${u.optedOutAt ? html` ${badge('opted out', 'bad')}` : ''}${restrictedBadge(u, ctx)}
      </h1>
      <p class="sub">${u.phone} · joined ${when(u.createdAt, ctx)}</p>
      ${restrictionPanel(u, ctx)}
      <dl class="panel facts">
        ${fact('Email', u.email ?? (u.emailVerifiedAt ? null : 'not verified'))}
        ${fact('Interests', interests.length ? interests.join(', ') : null)}
        ${fact('Gender', u.gender ? `${u.gender}, ${u.genderPreference === 'same' ? 'own gender only' : 'mixed is fine'}` : null)}
        ${fact('Skill', u.skillLevel)} ${fact('Area', u.homeArea)}
        ${fact('Availability', u.availability)}
        ${fact('Asked during signup', u.pendingRequest ? `${u.pendingRequest} (${ago(u.pendingRequestAt, ctx)})` : null)}
        ${fact('Opted out', u.optedOutAt ? when(u.optedOutAt, ctx) : null)}
      </dl>
      ${
        d.flags.length
          ? html`<h2>Open flags (${d.flags.length})</h2>
              <div class="panel card">
                ${d.flags.map(
                  (f) =>
                    html`<div class="flag">
                      <strong>${f.reason}</strong>
                      <span class="muted">${when(f.createdAt, ctx)}</span>
                      <p>${f.detail}</p>
                    </div>`,
                )}
              </div>`
          : ''
      }
      <h2>Conversation (${d.messages.length})</h2>
      <div class="panel">
        ${
          d.messages.length
            ? html`<div class="chat">${d.messages.map((m) => bubble(m, ctx))}</div>`
            : html`<div class="empty">No texts yet.</div>`
        }
      </div>
      <h2>Requests they made (${d.organized.length})</h2>
      ${d.organized.length ? html`<div class="cards">${d.organized.map((r) => requestCard(r, ctx, false))}</div>` : html`<div class="panel empty">None.</div>`}
      <h2>Invites they got (${d.invites.length})</h2>
      <div class="panel scroll">
        ${
          d.invites.length
            ? html`<table>
                <tr>
                  <th>From</th>
                  <th>What</th>
                  <th>When</th>
                  <th>Request</th>
                  <th>Their answer</th>
                </tr>
                ${d.invites.map(
                  (i) =>
                    html`<tr>
                      <td class="nowrap">
                        ${userLink(i.request.requesterId, i.requesterFirstName)}
                      </td>
                      <td>${requestTitle(i.request)} at ${i.request.location}</td>
                      <td class="nowrap">${when(i.request.startsAt, ctx)}</td>
                      <td>${statusBadge(i.request.status)}</td>
                      <td>
                        ${badge(INVITE_LABELS[i.invite.status], INVITE_TONES[i.invite.status])}
                      </td>
                    </tr>`,
                )}
              </table>`
            : html`<div class="empty">None.</div>`
        }
      </div>`,
  );
}

/** Open flags, grouped by person so repeats of one issue read as one. */
export function flagsPage(groups: FlagGroup[], ctx: PageContext): string {
  const total = groups.reduce((n, g) => n + g.flags.length, 0);
  return layout(
    'Flags',
    'flags',
    html`<h1>Flags</h1>
      <p class="sub">
        ${total} open, from ${groups.length}
        ${groups.length === 1 ? 'person or source' : 'people or sources'}
      </p>
      ${
        groups.length
          ? html`<div class="cards">
              ${groups.map(
                (g) =>
                  html`<div class="panel card">
                    <h3>
                      ${g.userId ? userLink(g.userId, g.firstName, g.phone ?? undefined) : 'System'}
                      <span class="badge warn">${g.flags.length}</span>
                    </h3>
                    ${g.flags.map(
                      (f) =>
                        html`<div class="flag">
                          <strong>${f.reason}</strong>
                          <span class="muted">${when(f.createdAt, ctx)}</span>
                          <p>${f.detail}</p>
                        </div>`,
                    )}
                  </div>`,
              )}
            </div>`
          : html`<div class="panel empty">Nothing needs a look.</div>`
      }`,
  );
}

/** Shown for a user id that does not exist. */
export function notFoundPage(): string {
  return layout(
    'Not found',
    null,
    html`<h1>Not found</h1>
      <p class="sub">No user with that id.</p>`,
  );
}
