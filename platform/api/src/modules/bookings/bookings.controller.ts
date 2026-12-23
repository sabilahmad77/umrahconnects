import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { TenantId, CurrentUser } from '../../common/decorators/tenant.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { RbacService } from '../rbac/rbac.service';
import { BookingsService } from './bookings.service';
import { CreateBookingDto } from './dto/create-booking.dto';
import {
  UpdateBookingDto,
  UpdateBookingStatusDto,
  AssignBookingGroupDto,
  AssignBookingPackageDto,
  SetBookingPaymentDto,
  CancelBookingDto,
  AddBookingPilgrimDto,
} from './dto/update-booking.dto';
import type { Principal } from '../auth/principal';
import { QueryBookingDto } from './dto/query-booking.dto';
import { QueryPackageDto } from './dto/query-package.dto';
import { CreatePackageDto } from './dto/create-package.dto';
import { UpdatePackageDto } from './dto/update-package.dto';

@ApiTags('bookings')
@Controller({ version: '1' })
@ApiBearerAuth()
export class BookingsController {
  constructor(
    private readonly bookingsService: BookingsService,
    private readonly rbac: RbacService,
  ) {}

  // ─── Bookings ───────────────────────────────────────────────────────────────

  @Get('bookings/stats')
  @RequirePermissions('booking:booking:read')
  @ApiOperation({ summary: 'Get booking counts by status' })
  async getStats(@TenantId() tenantId: string) {
    const data = await this.bookingsService.getBookingStats(tenantId);
    return { success: true, data };
  }

  @Get('bookings')
  @RequirePermissions('booking:booking:read')
  @ApiOperation({ summary: 'List bookings with filters and pagination' })
  async findAll(@TenantId() tenantId: string, @Query() query: QueryBookingDto) {
    const data = await this.bookingsService.findAllBookings(tenantId, query);
    return { success: true, data };
  }

  @Post('bookings')
  @RequirePermissions('booking:booking:create')
  @ApiOperation({ summary: 'Create a new booking with pilgrim assignments' })
  async create(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Body() dto: CreateBookingDto, @Req() req: any) {
    // A deposit is money received, so it needs the same capability as recording a payment.
    if (Number(dto.depositAmount ?? 0) > 0 && !(await this.rbac.permissionsFor(req)).has('finance:payment:process')) {
      throw new ForbiddenException('Missing required permissions: finance:payment:process');
    }
    const data = await this.bookingsService.create(tenantId, user?.sub ?? null, dto);
    return { success: true, data };
  }

  @Get('bookings/:id')
  @RequirePermissions('booking:booking:read')
  @ApiOperation({ summary: 'Get full booking detail with pilgrims' })
  async findOne(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const data = await this.bookingsService.findOneBooking(tenantId, id);
    return { success: true, data };
  }

  @Put('bookings/:id')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Update booking' })
  async update(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBookingDto,
    @CurrentUser() user: Principal,
  ) {
    const data = await this.bookingsService.updateBooking(tenantId, id, dto, user.sub);
    return { success: true, data };
  }

  @Put('bookings/:id/status')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Update booking status' })
  async updateStatus(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBookingStatusDto,
    @CurrentUser() user: Principal,
  ) {
    const data = await this.bookingsService.updateBookingStatus(tenantId, id, dto, user);
    return { success: true, data };
  }

  @Put('bookings/:id/assign-group')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Assign or unassign booking to a group' })
  async assignGroup(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: AssignBookingGroupDto) {
    return { success: true, data: await this.bookingsService.assignGroup(tenantId, id, body.groupId ?? null, user.sub) };
  }

  @Put('bookings/:id/assign-package')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Assign booking to a different package' })
  async assignPackage(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: AssignBookingPackageDto) {
    return { success: true, data: await this.bookingsService.assignPackage(tenantId, id, body.packageId, user.sub) };
  }

  @Put('bookings/:id/payment')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Update booking payment + status' })
  async setPayment(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: SetBookingPaymentDto) {
    return { success: true, data: await this.bookingsService.setPayment(tenantId, id, body, user) };
  }

  @Post('bookings/:id/cancel')
  @RequirePermissions('booking:booking:cancel')
  @ApiOperation({ summary: 'Cancel a booking with optional reason' })
  async cancel(
    @TenantId() tenantId: string,
    @CurrentUser() user: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelBookingDto,
  ) {
    return { success: true, data: await this.bookingsService.cancel(tenantId, id, body.reason, user) };
  }

  @Post('bookings/:id/generate-invoice')
  // Creating an invoice is a finance action: booking staff without invoice rights cannot bill.
  @RequirePermissions('booking:booking:update', 'finance:invoice:create')
  @ApiOperation({ summary: 'Generate a draft invoice from a booking' })
  async generateInvoice(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return { success: true, data: await this.bookingsService.generateInvoice(tenantId, id, user?.sub) };
  }

  @Post('bookings/:id/pilgrims')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Add a pilgrim to a booking' })
  async addPilgrim(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: AddBookingPilgrimDto) {
    return { success: true, data: await this.bookingsService.addPilgrim(tenantId, id, body.pilgrimId, user.sub) };
  }

  @Delete('bookings/:id/pilgrims/:pilgrimId')
  @RequirePermissions('booking:booking:update')
  @ApiOperation({ summary: 'Remove a pilgrim from a booking' })
  async removePilgrim(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('pilgrimId', ParseUUIDPipe) pilgrimId: string) {
    return { success: true, data: await this.bookingsService.removePilgrim(tenantId, id, pilgrimId, user.sub) };
  }

  // ─── Packages ────────────────────────────────────────────────────────────────

  @Get('packages')
  @RequirePermissions('booking:package:read')
  @ApiOperation({ summary: 'List packages: one page with page or limit, otherwise all of them' })
  async findPackages(@TenantId() tenantId: string, @Query() query: QueryPackageDto) {
    const data = await this.bookingsService.findPackages(tenantId, query);
    return { success: true, data };
  }

  @Post('packages')
  @RequirePermissions('booking:package:manage')
  @ApiOperation({ summary: 'Create a new package' })
  async createPackage(@TenantId() tenantId: string, @Body() dto: CreatePackageDto) {
    const data = await this.bookingsService.createPackage(tenantId, dto);
    return { success: true, data };
  }

  @Get('packages/:id')
  @RequirePermissions('booking:package:read')
  @ApiOperation({ summary: 'Get package details' })
  async findOnePackage(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const data = await this.bookingsService.findOnePackage(tenantId, id);
    return { success: true, data };
  }

  @Put('packages/:id')
  @RequirePermissions('booking:package:manage')
  @ApiOperation({ summary: 'Update package' })
  async updatePackage(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePackageDto,
  ) {
    const data = await this.bookingsService.updatePackage(tenantId, id, dto);
    return { success: true, data };
  }
}
