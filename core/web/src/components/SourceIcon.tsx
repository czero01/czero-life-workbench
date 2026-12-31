import React from 'react';
import { BookOpen, Bot, BriefcaseBusiness, CalendarDays, Clapperboard, Mail, MessagesSquare, Plug, Radar, ReceiptText } from 'lucide-react';
import { CALENDAR_FEATURES_TEMPORARILY_DELISTED } from './connectorVisibility.js';

const sources = {
  'email-imap': [Mail, '#397ad4'],
  'local-docs': [BookOpen, '#8060d2'],
  'agent-logs': [Bot, '#1e7b85'],
  'industry-radar': [Radar, '#248b72'],
  'creator-accounts': [Clapperboard, '#e26932'],
  'work-collab': [BriefcaseBusiness, '#465073'],
  'chat-stream': [MessagesSquare, '#359e5d'],
  'calendar-bills': [CALENDAR_FEATURES_TEMPORARILY_DELISTED ? ReceiptText : CalendarDays, '#d45757']
} as const;

export function SourceIcon({ id, small = false }: { id: string; small?: boolean }) {
  const [Icon, tint] = sources[id as keyof typeof sources] ?? [Plug, '#787873'];
  if (small) return <Icon size={15} aria-hidden="true" />;
  return <span className="source-icon" style={{color: tint}} aria-hidden="true"><Icon size={20} /></span>;
}
