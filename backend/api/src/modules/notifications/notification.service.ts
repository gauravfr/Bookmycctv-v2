import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import type { AppConfig } from '../../config/env.js';
import type { CredentialCryptoService } from '../devices/credential-crypto.service.js';
import { CameraAssignmentModel } from '../assignments/camera-assignment.model.js';
import { UserModel, type UserDocument } from '../users/user.model.js';
import {
  SecurityEventModel,
  severities,
  type EventType,
  type Severity,
} from '../security-events/security-event.model.js';
import { AlertRuleModel } from '../security-events/alert-rule.model.js';
import {
  NotificationModel,
  NotificationPreferenceModel,
  PushTokenModel,
} from './notification.model.js';
import { JobModel } from '../jobs/job.model.js';
import { ApiError } from '../../utils/api-error.js';
const rank = (s: Severity) => severities.indexOf(s);
const tokenHash = (v: string) => createHash('sha256').update(v).digest('hex');
const minutes = (value: string) => {
  const [hour = 0, minute = 0] = value.split(':').map(Number);
  return hour * 60 + minute;
};
export const isQuietTime = (
  date: Date,
  preference: { quietHours?: { start: string; end: string }; timeZone: string },
) => {
  if (!preference.quietHours) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: preference.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const now = value('hour') * 60 + value('minute');
  const start = minutes(preference.quietHours.start);
  const end = minutes(preference.quietHours.end);
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
};
export const receiptOutcome = (
  tickets: Array<{ id: string; tokenId: string }>,
  receipts: Record<string, { status: 'ok' | 'error'; details?: { error?: string } }>,
) => ({
  missing: tickets.filter((ticket) => !receipts[ticket.id]).map((ticket) => ticket.id),
  invalidTokenIds: tickets
    .filter((ticket) => receipts[ticket.id]?.details?.error === 'DeviceNotRegistered')
    .map((ticket) => ticket.tokenId),
  confirmed: tickets.some((ticket) => receipts[ticket.id]?.status === 'ok'),
});
export class NotificationService {
  public constructor(
    private readonly config: AppConfig,
    private readonly crypto: CredentialCryptoService,
  ) {}
  public async registerToken(
    user: UserDocument,
    input: { token: string; deviceId: string; platform: 'ANDROID' | 'IOS' },
  ) {
    if (!/^ExponentPushToken\[[\w-]+\]$|^ExpoPushToken\[[\w-]+\]$/.test(input.token))
      throw new ApiError(400, 'INVALID_EXPO_PUSH_TOKEN', 'Push token format is invalid');
    return PushTokenModel.findOneAndUpdate(
      { userId: user._id, deviceId: input.deviceId },
      {
        organizationId: user.organizationId!,
        userId: user._id,
        tokenHash: tokenHash(input.token),
        tokenEncrypted: this.crypto.encrypt(input.token),
        platform: input.platform,
        active: true,
        lastUsedAt: new Date(),
      },
      { upsert: true, new: true },
    );
  }
  public async recipients(eventId: Types.ObjectId, ruleId: Types.ObjectId) {
    const [event, rule] = await Promise.all([
      SecurityEventModel.findById(eventId),
      AlertRuleModel.findById(ruleId),
    ]);
    if (!event || !rule || !event.organizationId.equals(rule.organizationId))
      throw new ApiError(404, 'EVENT_OR_RULE_NOT_FOUND', 'Event or rule not found');
    const ids = new Set<string>();
    if (['ORGANIZATION_ADMINS', 'BOTH'].includes(rule.recipientPolicy)) {
      for (const u of await UserModel.find({
        organizationId: event.organizationId,
        role: 'INSTALLER_ADMIN',
        status: 'ACTIVE',
      })
        .select('_id')
        .lean())
        ids.add(u._id.toString());
    }
    if (event.cameraId && ['ASSIGNED_CLIENTS', 'BOTH'].includes(rule.recipientPolicy)) {
      for (const a of await CameraAssignmentModel.find({
        organizationId: event.organizationId,
        cameraId: event.cameraId,
        permissions: 'camera:events',
      })
        .select('clientId')
        .lean())
        ids.add(a.clientId.toString());
    }
    return { event, recipientIds: [...ids] };
  }
  public async dispatch(eventId: Types.ObjectId, ruleId: Types.ObjectId) {
    const { event, recipientIds } = await this.recipients(eventId, ruleId);
    for (const id of recipientIds) {
      const pref = await NotificationPreferenceModel.findOne({ userId: id });
      if (
        pref &&
        (rank(event.severity) < rank(pref.minimumSeverity) ||
          (pref.eventTypes.length && !pref.eventTypes.includes(event.eventType)))
      )
        continue;
      if (
        pref?.cameraIds.length &&
        event.cameraId &&
        !pref.cameraIds.some((c) => c.equals(event.cameraId!))
      )
        continue;
      const quiet = pref ? isQuietTime(event.occurredAt, pref) : false;
      const pushEligible = this.config.PUSH_ENABLED && pref?.pushEnabled === true && !quiet;
      const notification = await NotificationModel.findOneAndUpdate(
        { recipientUserId: id, securityEventId: event._id, type: 'SECURITY_EVENT' },
        {
          $setOnInsert: {
            organizationId: event.organizationId,
            title: event.eventType.replaceAll('_', ' '),
            body: `${event.severity} security event requires review`,
            severity: event.severity,
            read: false,
            deliveryState: pushEligible ? 'QUEUED' : 'IN_APP',
            deliveryAttempts: 0,
            retentionExpiresAt: new Date(
              Date.now() + this.config.NOTIFICATION_RETENTION_DAYS * 86400000,
            ),
          },
        },
        { upsert: true, new: true },
      );
      if (
        pushEligible &&
        !['ACCEPTED', 'CONFIRMED'].includes(notification.deliveryState)
      )
        await this.sendPush(notification._id, id, event);
    }
  }
  private async sendPush(
    notificationId: Types.ObjectId,
    userId: string,
    event: {
      _id: Types.ObjectId;
      cameraId?: Types.ObjectId;
      eventType: EventType;
      severity: Severity;
    },
  ) {
    const tokens = await PushTokenModel.find({ userId, active: true }).select('+tokenEncrypted');
    if (!tokens.length) {
      await NotificationModel.updateOne({ _id: notificationId }, { deliveryState: 'IN_APP' });
      return;
    }
    const messages = tokens.map((t) => ({
      to: this.crypto.decrypt(t.tokenEncrypted as never),
      title: 'BookMyCCTV security alert',
      body: `${event.eventType.replaceAll('_', ' ')} (${event.severity}) requires your attention.`,
      sound: 'default',
      priority: 'high',
      channelId: 'security-alerts',
      data: {
        notificationId: notificationId.toString(),
        securityEventId: event._id.toString(),
        cameraId: event.cameraId?.toString() ?? '',
        eventType: event.eventType,
      },
    }));
    const response = await fetch(this.config.EXPO_PUSH_API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new ApiError(502, 'EXPO_PUSH_FAILED', 'Expo Push API request failed');
    const result = (await response.json()) as {
      data?: Array<{ status: string; id?: string; details?: { error?: string } }>;
    };
    const tickets = result.data ?? [];
    for (const [i, ticket] of tickets.entries()) {
      if (ticket.details?.error === 'DeviceNotRegistered')
        await PushTokenModel.updateOne({ _id: tokens[i]?._id }, { active: false });
    }
    const accepted = tickets.some((t) => t.status === 'ok');
    await NotificationModel.updateOne(
      { _id: notificationId },
      {
        $set: {
          deliveryState: accepted ? 'ACCEPTED' : 'FAILED',
          providerTicketId: tickets.find((t) => t.id)?.id,
        },
        $inc: { deliveryAttempts: 1 },
      },
    );
    const acceptedTickets = tickets.flatMap((ticket, index) =>
      ticket.status === 'ok' && ticket.id && tokens[index]
        ? [{ id: ticket.id, tokenId: tokens[index]._id.toString() }]
        : [],
    );
    if (accepted)
      await JobModel.updateOne(
        { deduplicationKey: `receipt:${notificationId}` },
        {
          $setOnInsert: {
            type: 'PUSH_RECEIPTS',
            payload: { notificationId: notificationId.toString(), tickets: acceptedTickets },
            status: 'PENDING',
            attempts: 0,
            maxAttempts: 5,
            availableAt: new Date(Date.now() + 15 * 60 * 1000),
            retentionExpiresAt: new Date(Date.now() + this.config.JOB_RETENTION_DAYS * 86400000),
          },
        },
        { upsert: true },
      );
  }
  public async checkReceipts(
    notificationId: Types.ObjectId,
    tickets: Array<{ id: string; tokenId: string }>,
  ) {
    if (!tickets.length) return;
    const response = await fetch(this.config.EXPO_RECEIPTS_API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ids: tickets.map((ticket) => ticket.id) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      throw new ApiError(502, 'EXPO_RECEIPTS_FAILED', 'Expo receipt request failed');
    const result = (await response.json()) as {
      data?: Record<string, { status: 'ok' | 'error'; details?: { error?: string } }>;
    };
    const receipts = result.data ?? {};
    const outcome = receiptOutcome(tickets, receipts);
    if (outcome.missing.length)
      throw new ApiError(503, 'EXPO_RECEIPTS_PENDING', 'Expo receipts are not available yet');
    for (const id of outcome.invalidTokenIds)
      await PushTokenModel.updateOne({ _id: id }, { active: false });
    await NotificationModel.updateOne(
      { _id: notificationId },
      { deliveryState: outcome.confirmed ? 'CONFIRMED' : 'FAILED' },
    );
  }
  public async markReceiptUnknown(notificationId: Types.ObjectId) {
    await NotificationModel.updateOne(
      { _id: notificationId, deliveryState: 'ACCEPTED' },
      { deliveryState: 'UNKNOWN' },
    );
  }
}
