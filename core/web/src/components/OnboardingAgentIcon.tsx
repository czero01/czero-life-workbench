import React from 'react';
import { Bot } from 'lucide-react';
import type { LocalAgentId } from '../types/v2.js';

export function OnboardingAgentIcon({ id }: { id: LocalAgentId }) {
  const glyphs = {
    codex: (
      <>
        <path fill="#1e83ed" d="M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22Z" />
        <path stroke="white" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"
          d="M6.3 8.2 10.5 12l-4.2 3.8M12 15.8h5.7" />
      </>
    ),
    antigravity: (
      <>
        <path stroke="#4787fa" strokeWidth="3.8" strokeLinecap="round" d="M2 18c6-1 6-13 10-13s4 12 10 13" />
        <path stroke="#27b37c" strokeWidth="3.8" strokeLinecap="round" d="M2 18c3-.5 4.5-4 6-7.4" />
        <path stroke="#f9b233" strokeWidth="3.8" strokeLinecap="round" d="M16 10.6c1.5 3.4 3 6.9 6 7.4" />
        <path stroke="#f25341" strokeWidth="3.8" strokeLinecap="round" d="M18.7 15.8Q20.2 17.8 22 18" />
      </>
    ),
    opencode: <path fillRule="evenodd" d="M3 1h18v22H3zM7 5v14h10V5zM9 11h6v6H9z" />,
    cursor: (
      <>
        <path d="M12 .7 22 6.4v11.2l-10 5.7-10-5.7V6.4z" />
        <path fill="#aaa" d="M12 1.8 21 7H3z" />
        <path fill="white" d="M3 7h18l-9 14.8V12z" />
        <path fill="#888" d="M3 7v10l9 4.8z" />
      </>
    ),
    workbuddy: (
      <path fill="#8058ef" d="M2 7a3 3 0 0 1 5.8-1l2 6.3 1.6-4.4a2.7 2.7 0 0 1 5.1 0l.9 2.7 1-4.1c.8-3.4 6-2.3 5.1 1.3L20.8 18a3.3 3.3 0 0 1-6.2.3l-.9-2.6-1 2.6a3.6 3.6 0 0 1-6.8-.1z"/>
    ),
    'deepseek-harness': (
      <path fill="#4974f6" d="M1 9q4-5 10-1l6 5q2-2 1-6 2 0 3 2 1-2 3-2 0 5-4 6-1 6-8 6Q4 19 1 9m4 0q1 5 8 5L9 10Q7 8 5 9" />
    ),
    claude: (
      <g stroke="#d77550" strokeWidth="2.4" strokeLinecap="round">
        {[0, 31, 61, 89, 119, 149].map((angle) => (
          <path key={angle} transform={`rotate(${angle} 12 12)`} d="M2.5 12H21.5" />
        ))}
      </g>
    ),
    gemini: <path fill="#5884f1" d="M12 0Q13 11 24 12 13 13 12 24 11 13 0 12 11 11 12 0" />
  };
  if (id === 'custom') return <Bot size={22} aria-hidden="true" />;
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {glyphs[id === 'claude-desktop' ? 'claude' : id]}
    </svg>
  );
}
