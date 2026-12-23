import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { AnyAuthenticated } from '../../common/decorators/access.decorator';
import { CurrentUser } from '../../common/decorators/tenant.decorator';
import { OnboardingService } from './onboarding.service';
import { CreateOrganizationDto } from './dto/onboarding.dto';
import { deliverSession } from '../auth/session-cookie';
import { AuthService } from '../auth/auth.service';
import type { Principal } from '../auth/principal';

@ApiTags('onboarding')
@ApiBearerAuth()
@Controller({ path: 'onboarding', version: '1' })
export class OnboardingController {
  constructor(
    private readonly onboarding: OnboardingService,
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('organization')
  @HttpCode(HttpStatus.CREATED)
  @AnyAuthenticated()
  @Throttle({ default: { limit: 5, ttl: 60 * 60_000 } })
  @ApiOperation({ summary: 'Found an organization (pending KYC); returns a fresh session for the new role' })
  async create(
    @CurrentUser() user: Principal,
    @Body() dto: CreateOrganizationDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.onboarding.createOrganization(user, dto, {
      ip: (req as any).clientIp ?? req.ip,
      userAgent: req.headers['user-agent'],
    });
    // R10: the same delivery as every other sign-in — a native app gets the refresh token in
    // the body and no cookie; a browser gets only the httpOnly cookie in production.
    const tokens = deliverSession(req, res, result.tokens, {
      secure: this.config.get<string>('NODE_ENV') === 'production',
      refreshTtlSeconds: this.auth.refreshTtlSeconds,
      refreshInBody: this.config.get<string>('AUTH_REFRESH_TOKEN_IN_BODY', 'true') !== 'false',
    });
    return { success: true, data: { ...result, tokens } };
  }
}
