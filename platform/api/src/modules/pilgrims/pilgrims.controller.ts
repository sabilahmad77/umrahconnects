import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Header,
  Param,
  Query,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiBearerAuth, ApiConsumes, ApiOperation } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { TenantId, CurrentUser } from '../../common/decorators/tenant.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PilgrimsService } from './pilgrims.service';
import { DOCUMENT_MAX_BYTES } from '../storage/storage.service';
import { TravelerDocumentsService } from './traveler-documents.service';
import { TravelerErasureService } from './traveler-erasure.service';
import { CreatePilgrimDto } from './dto/create-pilgrim.dto';
import { UpdatePilgrimDto } from './dto/update-pilgrim.dto';
import { QueryPilgrimDto } from './dto/query-pilgrim.dto';
import { AddDocumentDto } from './dto/add-document.dto';
import { AssignFamilyGroupDto, AssignPilgrimToBookingDto } from './dto/pilgrim-assignment.dto';
import type { Principal } from '../auth/principal';

@ApiTags('pilgrims')
@Controller({ path: 'pilgrims', version: '1' })
@ApiBearerAuth()
export class PilgrimsController {
  constructor(
    private readonly pilgrimsService: PilgrimsService,
    private readonly erasure: TravelerErasureService,
    private readonly documents: TravelerDocumentsService,
  ) {}

  @Get('export')
  @RequirePermissions('crm:pilgrim:export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Disposition', 'attachment; filename="umrah-connect-travelers.csv"')
  @ApiOperation({ summary: 'CSV of every pilgrim the list filters match (not only one page)' })
  async export(@TenantId() tenantId: string, @CurrentUser() user: Principal, @Query() query: QueryPilgrimDto) {
    return this.pilgrimsService.exportCsv(tenantId, query, user);
  }

  @Get('stats')
  @RequirePermissions('crm:pilgrim:read')
  @ApiOperation({ summary: 'Get pilgrim counts by status' })
  async getStats(@TenantId() tenantId: string) {
    const data = await this.pilgrimsService.getStats(tenantId);
    return { success: true, data };
  }

  @Get()
  @RequirePermissions('crm:pilgrim:read')
  @ApiOperation({ summary: 'List pilgrims with pagination and filters' })
  async findAll(@TenantId() tenantId: string, @Query() query: QueryPilgrimDto) {
    const data = await this.pilgrimsService.findAll(tenantId, query);
    return { success: true, data };
  }

  @Post()
  @RequirePermissions('crm:pilgrim:create')
  @ApiOperation({ summary: 'Create a new pilgrim' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: Principal,
    @Body() dto: CreatePilgrimDto,
  ) {
    const data = await this.pilgrimsService.create(tenantId, dto, user?.sub ?? null);
    return { success: true, data };
  }

  @Get(':id')
  @RequirePermissions('crm:pilgrim:read')
  @ApiOperation({ summary: 'Get pilgrim with documents, bookings, and visa status' })
  async findOne(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const data = await this.pilgrimsService.findOne(tenantId, id);
    return { success: true, data };
  }

  @Put(':id')
  @RequirePermissions('crm:pilgrim:update')
  @ApiOperation({ summary: 'Update pilgrim' })
  async update(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePilgrimDto,
  ) {
    const data = await this.pilgrimsService.update(tenantId, id, dto);
    return { success: true, data };
  }

  @Delete(':id')
  @RequirePermissions('crm:pilgrim:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft delete pilgrim' })
  async remove(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const data = await this.pilgrimsService.remove(tenantId, id);
    return { success: true, data };
  }

  @Post(':id/restore')
  @RequirePermissions('crm:pilgrim:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bring back an archived pilgrim' })
  async restore(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return { success: true, data: await this.erasure.restore(user, id) };
  }

  @Delete(':id/permanent')
  @RequirePermissions('crm:pilgrim:delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Erase the personal data of an archived pilgrim. This cannot be undone' })
  async erase(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return { success: true, data: await this.erasure.erase(user, id) };
  }

  @Post(':id/documents')
  @RequirePermissions('crm:pilgrim:update')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1 } }))
  @ApiOperation({ summary: 'Upload a private document of a pilgrim' })
  async addDocument(
    @CurrentUser() user: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddDocumentDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Upload the document as a file. Web addresses are no longer accepted.');
    return { success: true, data: await this.documents.add(user, id, dto, file) };
  }

  @Delete(':id/documents/:docId')
  @RequirePermissions('crm:pilgrim:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a document of a pilgrim and its file' })
  async removeDocument(
    @CurrentUser() user: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
  ) {
    return { success: true, data: await this.documents.remove(user, id, docId) };
  }

  @Put(':id/family-group')
  @RequirePermissions('crm:pilgrim:update')
  @ApiOperation({ summary: 'Assign or unassign pilgrim to a family group' })
  async assignToFamilyGroup(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignFamilyGroupDto,
  ) {
    const data = await this.pilgrimsService.assignToFamilyGroup(tenantId, id, body.familyGroupId ?? null);
    return { success: true, data };
  }

  @Post(':id/bookings')
  @RequirePermissions('crm:pilgrim:update')
  @ApiOperation({ summary: 'Attach this pilgrim to an existing booking' })
  async assignToBooking(
    @TenantId() tenantId: string,
    @CurrentUser() user: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignPilgrimToBookingDto,
  ) {
    const data = await this.pilgrimsService.assignToBooking(tenantId, id, body.bookingId, user.sub);
    return { success: true, data };
  }
}
