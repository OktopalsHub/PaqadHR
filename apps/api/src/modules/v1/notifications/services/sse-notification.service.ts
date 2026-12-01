import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Client } from 'pg';
import { type Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { DataSource } from 'typeorm';

import { ENVIRONMENT } from '../../../../common/config/env.config';
import type { SSENotificationData } from '../../../../common/interfaces/ssenotification-data.interface';

interface SSEConnection {
  userId: string;
  tenantId?: string;
  connectionId: string;
  lastPing: Date;
}
export const SSE_NOTIFY_CHANNEL = 'sse_notifications';
/** Postgres caps a NOTIFY payload at 8000 bytes; stay safely below it. */
const MAX_NOTIFY_BYTES = 7000;
const RECONNECT_DELAYS_MS = [1000, 5000, 15000, 30000];

/** Shrinks a notification until it fits in a NOTIFY payload; the full record stays in the database. */
export function serializeForNotify(notification: SSENotificationData): string {
  let payload = JSON.stringify(notification);
  if (Buffer.byteLength(payload) <= MAX_NOTIFY_BYTES) return payload;
  payload = JSON.stringify({ ...notification, metadata: undefined, actionData: undefined });
  if (Buffer.byteLength(payload) <= MAX_NOTIFY_BYTES) return payload;
  return JSON.stringify({
    ...notification,
    title: notification.title.slice(0, 200),
    message: notification.message.slice(0, 500),
    metadata: undefined,
    actionData: undefined,
  });
}

export function parseNotifyPayload(payload: string): SSENotificationData | null {
  try {
    const parsed = JSON.parse(payload) as SSENotificationData;
    return { ...parsed, timestamp: new Date(parsed.timestamp) };
  } catch {
    return null;
  }
}

/**
 * Fans notifications out to every API instance through Postgres LISTEN/NOTIFY, so a browser
 * connected to instance B still receives an event raised on instance A. Without a database
 * listener (tests, outage) it degrades to delivering to this instance only.
 */
@Injectable()
export class SSENotificationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SSENotificationService.name);
  private readonly notificationSubject = new Subject<SSENotificationData>();
  private listener: Client | null = null;
  private listening = false;
  private shuttingDown = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private readonly connections = new Map<string, SSEConnection>();
  private readonly userConnections = new Map<string, Set<string>>();
  constructor(@Optional() private readonly dataSource?: DataSource) {
    this.cleanupTimer = setInterval(() => this.cleanupStaleConnections(), 5 * 60 * 1000);
    this.cleanupTimer.unref?.();
  }

  async onModuleInit(): Promise<void> {
    await this.connectListener();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.listening = false;
    const listener = this.listener;
    this.listener = null;
    await listener?.end().catch(() => undefined);
  }

  private async connectListener(): Promise<void> {
    const connectionString = ENVIRONMENT.DB.URL;
    if (!connectionString || this.shuttingDown) return;
    const client = new Client({ connectionString });
    try {
      client.on('notification', (message) => {
        if (message.channel !== SSE_NOTIFY_CHANNEL || !message.payload) return;
        const notification = parseNotifyPayload(message.payload);
        if (notification) this.notificationSubject.next(notification);
      });
      client.on('error', (error) => this.handleListenerLoss(client, error));
      client.on('end', () => this.handleListenerLoss(client));
      await client.connect();
      await client.query(`LISTEN ${SSE_NOTIFY_CHANNEL}`);
      this.listener = client;
      this.listening = true;
      this.reconnectAttempt = 0;
    } catch (error) {
      await client.end().catch(() => undefined);
      this.handleListenerLoss(client, error);
    }
  }

  private handleListenerLoss(client: Client, error?: unknown): void {
    if (this.listener && this.listener !== client) return;
    this.listener = null;
    this.listening = false;
    if (this.shuttingDown || this.reconnectTimer) return;
    if (error) {
      this.logger.warn(
        `SSE listener lost: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const delay =
      RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt++, RECONNECT_DELAYS_MS.length - 1)];
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectListener();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  /** Delivers to every instance via NOTIFY; falls back to this instance if that is not possible. */
  private publish(notification: SSENotificationData): void {
    if (!this.listening || !this.dataSource) {
      this.notificationSubject.next(notification);
      return;
    }
    this.dataSource
      .query('SELECT pg_notify($1, $2)', [SSE_NOTIFY_CHANNEL, serializeForNotify(notification)])
      .catch((error: unknown) => {
        this.logger.warn(
          `SSE publish failed, delivering locally: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.notificationSubject.next(notification);
      });
  }
  registerConnection(connectionId: string, userId: string, tenantId?: string): void {
    const connection: SSEConnection = {
      userId,
      tenantId,
      connectionId,
      lastPing: new Date(),
    };
    this.connections.set(connectionId, connection);
    if (!this.userConnections.has(userId)) {
      this.userConnections.set(userId, new Set());
    }
    this.userConnections.get(userId)!.add(connectionId);
  }
  unregisterConnection(connectionId: string): void {
    const connection = this.connections.get(connectionId);
    if (connection) {
      const userConnections = this.userConnections.get(connection.userId);
      if (userConnections) {
        userConnections.delete(connectionId);
        if (userConnections.size === 0) {
          this.userConnections.delete(connection.userId);
        }
      }
      this.connections.delete(connectionId);
    }
  }
  pingConnection(connectionId: string): void {
    const connection = this.connections.get(connectionId);
    if (connection) {
      connection.lastPing = new Date();
    }
  }
  getNotificationStream(connectionId: string): Observable<string> {
    const connection = this.connections.get(connectionId);
    if (!connection) {
      throw new NotFoundException('Connection not found');
    }
    return this.notificationSubject.pipe(
      filter((notification) => this.shouldReceiveNotification(notification, connection)),
      map((notification) => this.formatSSEMessage(notification)),
    );
  }
  sendToUser(
    userId: string,
    notification: Omit<SSENotificationData, 'recipientId' | 'timestamp'>,
  ): void {
    const notificationData: SSENotificationData = {
      ...notification,
      recipientId: userId,
      timestamp: new Date(),
    };
    this.publish(notificationData);
  }
  sendToTenant(
    tenantId: string,
    notification: Omit<SSENotificationData, 'tenantId' | 'timestamp'>,
  ): void {
    const notificationData: SSENotificationData = {
      ...notification,
      tenantId,
      timestamp: new Date(),
    };
    this.publish(notificationData);
  }
  sendSystemNotification(notification: Omit<SSENotificationData, 'timestamp'>): void {
    const notificationData: SSENotificationData = {
      ...notification,
      timestamp: new Date(),
    };
    this.publish(notificationData);
  }
  getActiveConnectionsCount(): number {
    return this.connections.size;
  }
  getUserConnectionsCount(userId: string): number {
    return this.userConnections.get(userId)?.size || 0;
  }
  getConnectionsInfo(): Array<{
    connectionId: string;
    userId: string;
    tenantId?: string;
    lastPing: Date;
  }> {
    return Array.from(this.connections.values()).map((conn) => ({
      connectionId: conn.connectionId,
      userId: conn.userId,
      tenantId: conn.tenantId,
      lastPing: conn.lastPing,
    }));
  }
  private shouldReceiveNotification(
    notification: SSENotificationData,
    connection: SSEConnection,
  ): boolean {
    if (!notification.tenantId && !notification.recipientId) {
      return true;
    }
    if (notification.recipientId && notification.recipientId === connection.userId) {
      return true;
    }
    if (
      notification.tenantId &&
      notification.tenantId === connection.tenantId &&
      !notification.recipientId
    ) {
      return true;
    }
    return false;
  }
  private formatSSEMessage(notification: SSENotificationData): string {
    const data = {
      id: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      metadata: notification.metadata,
      actionData: notification.actionData,
      timestamp: notification.timestamp.toISOString(),
    };
    return `data: ${JSON.stringify(data)}\n\n`;
  }
  private cleanupStaleConnections(): void {
    const staleThreshold = new Date(Date.now() - 10 * 60 * 1000);
    const staleConnections: string[] = [];
    for (const [connectionId, connection] of this.connections.entries()) {
      if (connection.lastPing < staleThreshold) {
        staleConnections.push(connectionId);
      }
    }
    staleConnections.forEach((connectionId) => {
      this.unregisterConnection(connectionId);
    });
  }
}
