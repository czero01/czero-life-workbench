import crypto from 'node:crypto';
import type { IngestedDocument } from '../../core/connectors/types.js';

export interface ParsedCalendarEvent {
  uid: string;
  summary: string;
  description?: string;
  location?: string;
  startAt: string;
  endAt?: string;
  organizer?: string;
  attendees: string[];
  categories: string[];
  status?: string;
  rrule?: string;
  allDay: boolean;
}

function unescapeIcalText(raw: string): string {
  return raw
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

export function parseIcalDateValue(rawValue: string): { iso: string; allDay: boolean } {
  const val = rawValue.trim();

  // YYYYMMDD (all-day date)
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(val);
  if (dateOnly) {
    return {
      iso: `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00.000Z`,
      allDay: true
    };
  }

  // YYYYMMDDTHHMMSSZ or YYYYMMDDTHHMMSS
  const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(val);
  if (dtMatch) {
    const [, y, mo, d, h, mi, s, z] = dtMatch;
    const isoRaw = `${y}-${mo}-${d}T${h}:${mi}:${s}${z ? 'Z' : ''}`;
    const parsed = new Date(isoRaw);
    if (!Number.isNaN(parsed.getTime())) {
      return { iso: parsed.toISOString(), allDay: false };
    }
  }

  const fallback = new Date(val);
  if (!Number.isNaN(fallback.getTime())) {
    return { iso: fallback.toISOString(), allDay: false };
  }
  return { iso: new Date().toISOString(), allDay: false };
}

/**
 * Zero-dependency RFC 5545 iCalendar (.ics) VEVENT parser.
 */
export function parseIcsCalendar(icsText: string): {
  calendarName: string;
  events: ParsedCalendarEvent[];
} {
  // RFC 5545 line unfolding: CRLF or LF followed by a single space or tab
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  let calendarName = '系统日历';
  const events: ParsedCalendarEvent[] = [];
  let inEvent = false;
  let current: Partial<ParsedCalendarEvent> & { attendees: string[]; categories: string[] } = {
    attendees: [],
    categories: []
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.toUpperCase() === 'BEGIN:VEVENT') {
      inEvent = true;
      current = { attendees: [], categories: [] };
      continue;
    }

    if (line.toUpperCase() === 'END:VEVENT') {
      inEvent = false;
      const summary = current.summary || '(无标题日程)';
      const startAt = current.startAt || new Date().toISOString();
      const uid =
        current.uid ||
        crypto.createHash('sha1').update(`${summary}:${startAt}`).digest('hex').slice(0, 16);
      events.push({
        uid,
        summary,
        description: current.description,
        location: current.location,
        startAt,
        endAt: current.endAt,
        organizer: current.organizer,
        attendees: Array.from(new Set(current.attendees)),
        categories: Array.from(new Set(current.categories)),
        status: current.status,
        rrule: current.rrule,
        allDay: current.allDay ?? false
      });
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const keySection = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);
    const [rawProp, ...paramParts] = keySection.split(';');
    const prop = rawProp.toUpperCase();

    if (!inEvent) {
      if (prop === 'X-WR-CALNAME' && value.trim()) {
        calendarName = unescapeIcalText(value);
      }
      continue;
    }

    switch (prop) {
      case 'UID':
        current.uid = value.trim();
        break;
      case 'SUMMARY':
        current.summary = unescapeIcalText(value);
        break;
      case 'DESCRIPTION':
        current.description = unescapeIcalText(value);
        break;
      case 'LOCATION':
        current.location = unescapeIcalText(value);
        break;
      case 'DTSTART': {
        const parsed = parseIcalDateValue(value);
        current.startAt = parsed.iso;
        current.allDay = parsed.allDay;
        break;
      }
      case 'DTEND': {
        const parsed = parseIcalDateValue(value);
        current.endAt = parsed.iso;
        break;
      }
      case 'ORGANIZER': {
        const cnMatch = /CN=(?:"([^"]+)"|([^;]+))/i.exec(paramParts.join(';'));
        const email = value.replace(/^mailto:/i, '').trim();
        current.organizer = cnMatch ? `${cnMatch[1] ?? cnMatch[2]} <${email}>` : email;
        break;
      }
      case 'ATTENDEE': {
        const cnMatch = /CN=(?:"([^"]+)"|([^;]+))/i.exec(paramParts.join(';'));
        const email = value.replace(/^mailto:/i, '').trim();
        const label = cnMatch ? `${cnMatch[1] ?? cnMatch[2]} <${email}>` : email;
        if (label) current.attendees.push(label);
        break;
      }
      case 'CATEGORIES': {
        const cats = value
          .split(',')
          .map((c) => unescapeIcalText(c))
          .filter(Boolean);
        current.categories.push(...cats);
        break;
      }
      case 'STATUS':
        current.status = value.trim();
        break;
      case 'RRULE':
        current.rrule = value.trim();
        break;
      default:
        break;
    }
  }

  return { calendarName, events };
}

export function calendarEventsToDocuments(
  calendarName: string,
  events: ParsedCalendarEvent[],
  sourceLabel: string
): IngestedDocument[] {
  return events.map((ev) => {
    const participants = Array.from(
      new Set([ev.organizer, ...ev.attendees].filter((x): x is string => Boolean(x)))
    );

    const lines = [
      `日历：${calendarName}`,
      `日程标题：${ev.summary}`,
      `开始时间：${ev.startAt}${ev.allDay ? '（全天）' : ''}`,
      ev.endAt ? `结束时间：${ev.endAt}` : '',
      ev.location ? `地点：${ev.location}` : '',
      participants.length > 0 ? `参与人：${participants.join('、')}` : '',
      ev.rrule ? `重复规则：${ev.rrule}` : '',
      ev.description ? `\n【备注详情】\n${ev.description}` : ''
    ].filter(Boolean);

    return {
      connectorId: 'calendar-bills',
      sourceType: 'calendar-event',
      externalId: `ics:${ev.uid}`,
      title: `【日程】${ev.summary}`.slice(0, 260),
      content: lines.join('\n').trim(),
      author: ev.organizer ?? calendarName,
      participants: participants.length > 0 ? participants : undefined,
      occurredAt: ev.startAt,
      tags: ['calendar', ...ev.categories.slice(0, 8)],
      meta: {
        calendarName,
        sourceLabel,
        uid: ev.uid,
        startAt: ev.startAt,
        endAt: ev.endAt,
        location: ev.location,
        allDay: ev.allDay,
        status: ev.status,
        rrule: ev.rrule
      }
    };
  });
}
