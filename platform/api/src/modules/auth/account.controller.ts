import { Body, Controller, Delete, HttpCode, HttpStatus, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { AllowPendingTenant, AnyAuthenticated } from '../../common/decorators/access.decorator';
import { CurrentUser } from '../../common/decorators/tenant.decorator';
import { SkipAutoAudit } from '../../common/interceptors/audit.interceptor';
import { AccountDeletionService } from './account-deletion.service';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { clearCookie, refreshCookieName } from './session-cookie';
import type { Principal } from './principal';

@ApiTags('auth')
@ApiBearerAuth()
@Controller({ path: 'auth', version: '1' })
export class AccountController {
  constructor(
    private readonly deletion: AccountDeletionService,
    private readonly config: ConfigService,
  ) {}

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AnyAuthenticated()
  @AllowPendingTenant()
  @SkipAutoAudit()
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @ApiOperation({ summary: 'Delete the signed-in account (password, or a Google sign-in in the last 10 minutes)' })
  async deleteMe(
    @CurrentUser() user: Principal,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.deletion.deleteOwnAccount(user, dto?.password);
    const secure = this.config.get<string>('NODE_ENV') === 'production';
    clearCookie(res, refreshCookieName(secure), secure);
  }
}
