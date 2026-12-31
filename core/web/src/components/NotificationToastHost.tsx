import { AlertTriangle, Bell, CheckCircle2, Info, Settings, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { BrowserNotificationAlertEvent } from '../../../notifications/types.js';
import '../styles/notifications.css';

export interface NotificationToastHostProps {
  latestAlert: BrowserNotificationAlertEvent | null;
  onOpenSettings?: () => void;
}

const MAX_VISIBLE_TOASTS = 4;

export const NotificationToastHost: React.FC<NotificationToastHostProps> = ({
  latestAlert,
  onOpenSettings
}) => {
  const [toasts, setToasts] = useState<BrowserNotificationAlertEvent[]>([]);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = (id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  };

  useEffect(() => {
    if (!latestAlert || seenIdsRef.current.has(latestAlert.id)) {
      return;
    }
    seenIdsRef.current.add(latestAlert.id);
    if (seenIdsRef.current.size > 120) {
      const first = seenIdsRef.current.values().next().value;
      if (first) seenIdsRef.current.delete(first);
    }

    // Trigger native browser Notification API when permitted and either tab is backgrounded or user ran test
    if (
      latestAlert.nativePopup &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted' &&
      (document.hidden || latestAlert.category === 'test')
    ) {
      try {
        const nativeNtf = new Notification(latestAlert.title, {
          body: latestAlert.body,
          icon: '/mark.svg',
          tag: latestAlert.id
        });
        nativeNtf.onclick = () => {
          try {
            window.focus();
            if (latestAlert.url) {
              window.open(latestAlert.url, '_blank', 'noopener,noreferrer');
            } else {
              onOpenSettings?.();
            }
          } finally {
            nativeNtf.close();
          }
        };
      } catch {
        // Ignore browser notification construction restrictions on insecure contexts
      }
    }

    if (latestAlert.toastInForeground) {
      setToasts((prev) => [latestAlert, ...prev].slice(0, MAX_VISIBLE_TOASTS));
      const ttlMs =
        latestAlert.level === 'urgent' || latestAlert.level === 'warning' ? 11_000 : 6500;
      const timer = window.setTimeout(() => {
        timersRef.current.delete(latestAlert.id);
        setToasts((prev) => prev.filter((item) => item.id !== latestAlert.id));
      }, ttlMs);
      timersRef.current.set(latestAlert.id, timer);
    }
  }, [latestAlert, onOpenSettings]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current.values()) {
        window.clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, []);

  if (toasts.length === 0) {
    return null;
  }

  return (
    <div className="cz-ntf-toast-stack" aria-live="polite" aria-label="站内通知提醒">
      {toasts.map((item) => {
        const LevelIcon =
          item.level === 'urgent' || item.level === 'warning'
            ? AlertTriangle
            : item.level === 'success'
              ? CheckCircle2
              : item.level === 'info'
                ? Bell
                : Info;
        return (
          <div
            key={item.id}
            className={`cz-ntf-toast is-${item.level}`}
            role="status"
          >
            <div className="cz-ntf-toast-icon" aria-hidden="true">
              <LevelIcon size={16} />
            </div>
            <div className="cz-ntf-toast-body">
              <strong className="cz-ntf-toast-title">{item.title}</strong>
              <p className="cz-ntf-toast-text">{item.body}</p>
              <div className="cz-ntf-toast-foot">
                {item.url ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="cz-ntf-toast-link"
                    onClick={() => dismissToast(item.id)}
                  >
                    打开链接
                  </a>
                ) : onOpenSettings ? (
                  <button
                    type="button"
                    className="cz-ntf-toast-link"
                    onClick={() => {
                      dismissToast(item.id);
                      onOpenSettings();
                    }}
                  >
                    <Settings size={11} aria-hidden="true" />
                    <span>通知设置</span>
                  </button>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              className="cz-ntf-toast-close"
              aria-label="关闭通知"
              onClick={() => dismissToast(item.id)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
