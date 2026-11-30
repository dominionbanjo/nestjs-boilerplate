import { Module } from '@nestjs/common';
import { MailModule } from '../../common/mail/mail.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { TokenService } from './token.service';
import { TwoFactorService } from './two-factor.service';

@Module({
  imports: [MailModule],
  controllers: [AuthController],
  providers: [AuthService, SessionService, TokenService, TwoFactorService],
  exports: [AuthService, SessionService, TokenService, TwoFactorService],
})
export class AuthModule {}
