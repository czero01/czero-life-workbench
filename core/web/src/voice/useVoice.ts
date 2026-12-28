import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VoiceSession, type VoiceRequest, type VoiceView } from './voiceSession.js';

export function useVoice(open: boolean, ask: VoiceRequest, onError: (reason: string) => void) {
  const [view, setView] = useState<VoiceView | null>(null);
  const call = useRef<VoiceSession | null>(null);
  // Always use the most recently resolved chat session ID on the next spoken turn.
  const request = useRef(ask);
  useLayoutEffect(() => {
    request.current = ask;
  });
  const stop = useCallback(() => call.current?.end(), []);
  const action = useCallback(() => call.current?.action(), []);
  const transfer = useCallback(() => call.current?.transfer(), []);
  useEffect(() => {
    if (!open) stop();
    return stop;
  }, [open, stop]);
  function start() {
    if (call.current) return;
    const session = new VoiceSession(
      (turn) => request.current(turn),
      setView,
      (reason) => {
        call.current = null;
        setView(null);
        if (reason) onError(reason);
      }
    );
    call.current = session;
    void session.start();
  }
  return { view, start, stop, action, transfer };
}
