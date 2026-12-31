import type { BrowserNotificationAlertEvent } from '../../../notifications/types.js';

export type BrowserPermission = NotificationPermission | 'unsupported' | 'insecure';

export function browserPermission(): BrowserPermission {
  if (typeof window === 'undefined' || !window.Notification) return 'unsupported';
  if (window.isSecureContext === false) return 'insecure';
  return Notification.permission;
}

export interface TestFeedback {
  type: 'ok' | 'warn' | 'error';
  text: string;
  hint?: string;
}

// The SSE frame and the HTTP test response can arrive in either order.
// Match only this tab's result for the exact test, never another online tab.
const receipts = new Map<string, TestFeedback>();
const waiting = new Map<string, (receipt: TestFeedback) => void>();

function report(id: string, result: TestFeedback) {
  const resolve = waiting.get(id);
  if (resolve) return resolve(result);
  receipts.set(id, result);
  if (receipts.size > 32) receipts.delete(receipts.keys().next().value!);
}

export function waitForBrowserTest(id: string): Promise<TestFeedback> {
  const received = receipts.get(id);
  if (received) {
    receipts.delete(id);
    return Promise.resolve(received);
  }
  return new Promise((resolve) => {
    const timeout = window.setTimeout(() => {
      waiting.delete(id);
      resolve({
        type: 'warn', text: '当前页面没有收到测试通知。',
        hint: '请检查工作台是否在线，刷新页面后重试。'
      });
    }, 4500);
    waiting.set(id, (result) => {
      window.clearTimeout(timeout);
      waiting.delete(id);
      resolve(result);
    });
  });
}

export function notifyBrowser(alert: BrowserNotificationAlertEvent, openSettings?: () => void) {
  const test = alert.category === 'test';
  const prefix = alert.toastInForeground ? '已收到站内横幅。' : '当前页面已收到通知。';
  const fail = (text: string, hint?: string) => {
    if (test) report(alert.id, { type: 'warn', text: prefix + text, hint });
  };
  if (!alert.nativePopup) {
    if (test) report(alert.id, alert.toastInForeground
      ? { type: 'ok', text: '已收到站内横幅。系统通知未开启。' }
      : { type: 'warn', text: '两种提醒方式均已关闭。' });
    return;
  }
  // A visible window can still be behind another app. Native-only users also
  // need a reminder when the workbench itself has focus.
  if (!test && alert.toastInForeground && !document.hidden && document.hasFocus()) return;
  const permission = browserPermission();
  if (permission !== 'granted') {
    fail(permission === 'default' ? '请先允许浏览器发送系统通知。'
      : permission === 'denied' ? '站点通知权限已被阻止，请在地址栏的站点设置中允许通知。'
      : permission === 'insecure' ? '系统通知需要 HTTPS 或本机地址。' : '当前浏览器不支持系统通知。');
    return;
  }

  const hint = '请检查操作系统是否允许此浏览器发出通知，以及是否开启了专注或勿扰模式。';
  try {
    const notification = new Notification(alert.title, {
      body: alert.body, icon: '/mark.svg', tag: alert.id
    });
    notification.onclick = () => {
      try {
        window.focus();
        if (alert.url) window.open(alert.url, '_blank', 'noopener,noreferrer');
        else openSettings?.();
      } finally {
        notification.close();
      }
    };
    if (test) {
      const finish = (result: TestFeedback) => {
        window.clearTimeout(timer);
        notification.onshow = notification.onerror = null;
        report(alert.id, result);
      };
      const timer = window.setTimeout(() => finish({
        type: 'warn', text: prefix + '浏览器未确认系统通知是否显示。', hint
      }), 3000);
      notification.onshow = () => finish({
        type: 'ok', text: prefix + '浏览器已确认显示系统通知。', hint: '若没有看到弹窗，' + hint
      });
      notification.onerror = () => finish({ type: 'warn', text: prefix + '系统通知显示失败。', hint });
    }
  } catch {
    fail('无法创建系统通知。', '此浏览器可能限制网页弹窗，可尝试本机桌面通道。');
  }
}
