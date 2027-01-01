export const AUTO_LOCK_PRESETS = [3, 5, 10, 15, 30, 60] as const;

export function evaluatePasswordStrength(pwd: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  className: string;
} {
  if (!pwd) return { score: 0, label: '未输入', className: 'is-empty' };
  let points = 0;
  if (pwd.length >= 8) points += 1;
  if (pwd.length >= 12) points += 1;
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) points += 1;
  if (/\d/.test(pwd)) points += 1;
  if (/[^a-zA-Z0-9]/.test(pwd)) points += 1;

  if (pwd.length < 8) return { score: 1, label: '至少 8 位', className: 'is-weak' };
  if (points <= 2) return { score: 2, label: '偏弱', className: 'is-fair' };
  if (points <= 3) return { score: 3, label: '良好', className: 'is-good' };
  return { score: 4, label: '高强度', className: 'is-strong' };
}

export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}
