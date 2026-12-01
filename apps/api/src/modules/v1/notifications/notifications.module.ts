import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { TenantRoleGuard } from '../../../common/guards/tenant-member-role.guard';
import { ActivitiesModule } from '../activities/activities.module';
import { TenantMembersModule } from '../tenant-members/tenant-members.module';
import { Tenant } from '../tenants/entities/tenant.entity';
import { NotificationPreferenceController } from './controllers/notification-preference.controller';
import { NotificationController } from './controllers/notification.controller';
import { NotificationPreference } from './entities/notification-preference.entity';
import { Notification } from './entities/notification.entity';
import { NotificationEventListener } from './listeners/notification-event.listener';
import { EmailSender } from './services/email-sender';
import { EmailTemplateService } from './services/email-template.service';
import { EmailService } from './services/email.service';
import { EngagementNotificationsService } from './services/engagement-notifications.service';
import { LeaveNotificationsService } from './services/leave-notifications.service';
import { MemberNotificationsService } from './services/member-notifications.service';
import { NotificationDeliveryService } from './services/notification-delivery.service';
import { NotificationHelperService } from './services/notification-helper.service';
import { NotificationPreferenceService } from './services/notification-preference.service';
import { NotificationService } from './services/notification.service';
import { PayrollNotificationsService } from './services/payroll-notifications.service';
import { SSENotificationService } from './services/sse-notification.service';
import { SystemNotificationsService } from './services/system-notifications.service';
import { TenantNameService } from './services/tenant-name.service';
import { ZeptomailEmailSender } from './services/zeptomail-email.sender';

@Module({
  imports: [
    TypeOrmModule.forFeature([Notification, NotificationPreference, Tenant]),
    TenantMembersModule,
    ActivitiesModule,
  ],
  controllers: [NotificationController, NotificationPreferenceController],
  providers: [
    EmailTemplateService,
    NotificationService,
    NotificationDeliveryService,
    NotificationPreferenceService,
    { provide: EmailSender, useClass: ZeptomailEmailSender },
    EmailService,
    SSENotificationService,
    NotificationHelperService,
    MemberNotificationsService,
    PayrollNotificationsService,
    LeaveNotificationsService,
    EngagementNotificationsService,
    SystemNotificationsService,
    TenantNameService,
    NotificationEventListener,
    TenantRoleGuard,
  ],
  exports: [
    EmailTemplateService,
    NotificationService,
    NotificationDeliveryService,
    NotificationPreferenceService,
    EmailService,
    SSENotificationService,
    NotificationHelperService,
    MemberNotificationsService,
    PayrollNotificationsService,
    LeaveNotificationsService,
    EngagementNotificationsService,
    SystemNotificationsService,
    TenantNameService,
  ],
})
export class NotificationsModule {}
