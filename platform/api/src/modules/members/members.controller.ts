import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AnyAuthenticated } from '../../common/decorators/access.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/tenant.decorator';
import type { Principal } from '../auth/principal';
import { requestContext } from '../pilgrims/account-links/pilgrim-account-links.controller';
import { InvitationAnswersService } from './invitation-answers.service';
import { InviteMemberDto, MemberInvitationTokenDto, MemberRoleDto } from './members.dto';
import { MemberRemovalService } from './member-removal.service';
import { MembersService } from './members.service';

const MIN = 60_000;

/**
 * An organization's own team. Reading needs `core:user:read`; every change is also checked in
 * the service (MembersService.assertManager), because the administrator of a visa agency holds
 * no `core:role:manage` of their own.
 */
@ApiTags('organization')
@ApiBearerAuth()
@Controller({ path: 'organization/members', version: '1' })
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly removal: MemberRemovalService,
  ) {}

  @Get()
  @RequirePermissions('core:user:read')
  @ApiOperation({ summary: "The caller's organization: members, their roles, and what the caller may change" })
  async list(@CurrentUser() user: Principal) {
    return { success: true, data: await this.members.list(user) };
  }

  @Post('invitations')
  @RequirePermissions('core:user:read')
  @Throttle({ default: { limit: 30, ttl: 60 * MIN } })
  @ApiOperation({ summary: 'Invite someone by email, or send their waiting invitation again with a new link' })
  async invite(@CurrentUser() user: Principal, @Body() dto: InviteMemberDto, @Req() req: Request) {
    return { success: true, data: await this.members.invite(user, dto, requestContext(req)) };
  }

  @Delete('invitations/:id')
  @RequirePermissions('core:user:read')
  @ApiOperation({ summary: 'Withdraw a waiting invitation' })
  async withdraw(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return { success: true, data: await this.members.withdraw(user, id, requestContext(req)) };
  }

  @Delete(':userId')
  @RequirePermissions('core:user:read')
  @ApiOperation({ summary: 'Remove a member from the organization. Their access and sessions end at once; records stay' })
  async remove(@CurrentUser() user: Principal, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    return { success: true, data: await this.removal.remove(user, userId, requestContext(req)) };
  }

  @Post(':userId/roles')
  @RequirePermissions('core:user:read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Give a member a role, for example administrator' })
  async grant(@CurrentUser() user: Principal, @Param('userId', ParseUUIDPipe) userId: string, @Body() dto: MemberRoleDto, @Req() req: Request) {
    return { success: true, data: await this.members.setRole(user, userId, dto.roleId, true, requestContext(req)) };
  }

  @Delete(':userId/roles/:roleId')
  @RequirePermissions('core:user:read')
  @ApiOperation({ summary: 'Take a role away from another member' })
  async revoke(
    @CurrentUser() user: Principal,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Req() req: Request,
  ) {
    return { success: true, data: await this.members.setRole(user, userId, roleId, false, requestContext(req)) };
  }
}

/** The invited person's side: signed in, but not in the organization yet. */
@ApiTags('organization')
@ApiBearerAuth()
@Controller({ path: 'organization-invitations', version: '1' })
export class InvitationAnswersController {
  constructor(private readonly answers: InvitationAnswersService) {}

  @Post('preview')
  @AnyAuthenticated()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 10 * MIN } })
  @ApiOperation({ summary: 'Which organization and role this invitation is for' })
  async preview(@CurrentUser() user: Principal, @Body() dto: MemberInvitationTokenDto) {
    return { success: true, data: await this.answers.preview(user, dto.token) };
  }

  @Post('accept')
  @AnyAuthenticated()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 10 * MIN } })
  @ApiOperation({ summary: 'Join the organization. Every session ends; sign in again to open its workspace' })
  async accept(@CurrentUser() user: Principal, @Body() dto: MemberInvitationTokenDto, @Req() req: Request) {
    return { success: true, data: await this.answers.accept(user, dto.token, requestContext(req)) };
  }

  @Post('decline')
  @AnyAuthenticated()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 10 * MIN } })
  @ApiOperation({ summary: 'Decline the invitation' })
  async decline(@CurrentUser() user: Principal, @Body() dto: MemberInvitationTokenDto, @Req() req: Request) {
    return { success: true, data: await this.answers.decline(user, dto.token, requestContext(req)) };
  }
}
