import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ENVIRONMENT } from 'src/common/config/env.config';

import { InvitationsModule } from '../invitations/invitations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TenantMembersModule } from '../tenant-members/tenant-members.module';
import { TenantsModule } from '../tenants/tenants.module';
import { User } from '../users/entities/user.entity';
import { UserRepository } from '../users/repositories/users.repository';
import { UsersModule } from '../users/users.module';
import { AuthPasswordController } from './auth-password.controller';
import { AuthSessionController } from './auth-session.controller';
import { AuthService } from './auth.service';
import { Account } from './entities/account.entity';
import { Session } from './entities/session.entity';
import { Verification } from './entities/verification.entity';
import { GoogleAuthGuard } from './guards/google-auth.guard';
import { AuthCredentialService } from './services/auth-credential.service';
import { AuthEmailVerificationService } from './services/auth-email-verification.service';
import { AuthOAuthService } from './services/auth-oauth.service';
import { AuthPasswordService } from './services/auth-password.service';
import { AuthSessionCleanupService } from './services/auth-session-cleanup.service';
import { AuthSessionService } from './services/auth-session.service';
import { GoogleStrategy, JwtStrategy, LocalStrategy } from './strategies';

const googleOAuthConfigured = Boolean(
  ENVIRONMENT.GOOGLE.CLIENT_ID &&
  ENVIRONMENT.GOOGLE.CLIENT_SECRET &&
  ENVIRONMENT.GOOGLE.CALLBACK_URL,
);

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.register({
      secret: ENVIRONMENT.JWT.ACCESS_SECRET,
      signOptions: {
        expiresIn: ENVIRONMENT.JWT.ACCESS_EXPIRES_IN as
          | number
          | `${number}${'s' | 'm' | 'h' | 'd'}`,
      },
    }),
    TypeOrmModule.forFeature([User, Account, Session, Verification]),
    InvitationsModule,
    NotificationsModule,
    UsersModule,
    TenantMembersModule,
    TenantsModule,
  ],
  providers: [
    AuthService,
    AuthCredentialService,
    AuthSessionService,
    AuthSessionCleanupService,
    AuthEmailVerificationService,
    AuthPasswordService,
    AuthOAuthService,
    UserRepository,
    JwtStrategy,
    LocalStrategy,
    ...(googleOAuthConfigured ? [GoogleStrategy] : []),
    GoogleAuthGuard,
  ],
  exports: [
    AuthService,
    AuthCredentialService,
    AuthSessionService,
    AuthEmailVerificationService,
    AuthPasswordService,
    AuthOAuthService,
  ],
  controllers: [AuthSessionController, AuthPasswordController],
})
export class AuthModule {}
