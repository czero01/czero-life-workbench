import type {
  NotificationChannelId,
  NotificationDispatchResult,
  NotificationSendInput,
  NotificationTestInput,
  NotificationsConfigPatch,
  NotificationsStatusSnapshot
} from '../../../notifications/types.js';

export type {
  NotificationChannelId,
  NotificationDispatchResult,
  NotificationSendInput,
  NotificationTestInput,
  NotificationsConfigPatch,
  NotificationsStatusSnapshot
};

export interface NotificationTestResponse extends NotificationDispatchResult {
  status: NotificationsStatusSnapshot;
}

async function parseNotificationError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    const json = JSON.parse(text) as {
      message?: string;
      error?: string | { message?: string };
    };
    if (typeof json.error === 'object' && json.error?.message) return json.error.message;
    if (typeof json.error === 'string' && json.error) return json.error;
    if (typeof json.message === 'string' && json.message) return json.message;
    return `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export async function fetchNotificationsStatus(): Promise<NotificationsStatusSnapshot> {
  const res = await fetch('/api/notifications/status', {
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseNotificationError(res, '获取通知配置失败'));
  }
  const data = (await res.json()) as { ok?: boolean; status?: NotificationsStatusSnapshot };
  if (!data?.status) {
    throw new Error('通知状态接口返回结构不完整');
  }
  return data.status;
}

export async function updateNotificationsConfig(
  patch: NotificationsConfigPatch
): Promise<NotificationsStatusSnapshot> {
  const res = await fetch('/api/notifications/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    throw new Error(await parseNotificationError(res, '保存通知配置失败'));
  }
  const data = (await res.json()) as { ok?: boolean; status?: NotificationsStatusSnapshot };
  if (!data?.status) {
    throw new Error('保存通知配置返回结构不完整');
  }
  return data.status;
}

export async function testNotificationChannel(
  input?: NotificationTestInput
): Promise<NotificationTestResponse> {
  const res = await fetch('/api/notifications/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input ?? {})
  });
  if (!res.ok) {
    throw new Error(await parseNotificationError(res, '发送测试通知失败'));
  }
  return (await res.json()) as NotificationTestResponse;
}

export async function sendCustomNotification(
  input: NotificationSendInput
): Promise<NotificationDispatchResult> {
  const res = await fetch('/api/notifications/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input)
  });
  if (!res.ok) {
    throw new Error(await parseNotificationError(res, '发送通知失败'));
  }
  return (await res.json()) as NotificationDispatchResult;
}

export async function clearNotificationHistoryApi(): Promise<NotificationsStatusSnapshot> {
  const res = await fetch('/api/notifications/history', {
    method: 'DELETE',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseNotificationError(res, '清空通知记录失败'));
  }
  const data = (await res.json()) as { ok?: boolean; status?: NotificationsStatusSnapshot };
  if (!data?.status) {
    throw new Error('清空通知记录返回结构不完整');
  }
  return data.status;
}

export async function cancelScheduledReminder(scheduleId: string, deliverAt: string) {
  const response = await fetch('/api/notifications/scheduled/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ scheduleId, deliverAt })
  });
  if (!response.ok) throw new Error(await parseNotificationError(response, '取消定时通知失败'));
  return await response.json() as { cancelled: boolean; status: NotificationsStatusSnapshot };
}
