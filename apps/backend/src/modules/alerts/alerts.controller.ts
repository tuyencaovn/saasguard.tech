import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { AlertsService } from './alerts.service';
import { CrashDetectionService } from './crash-detection.service';
import { CreateThresholdDto } from './dto/create-threshold.dto';
import { UpdateThresholdDto } from './dto/update-threshold.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User, UserRole } from '../users/entities/user.entity';
import { Roles } from '../auth/decorators/roles.decorator';

@Controller('alerts')
export class AlertsController {
  constructor(
    private readonly alertsService: AlertsService,
    private readonly crashDetectionService: CrashDetectionService,
  ) {}

  // Thresholds
  @Post('thresholds')
  @Roles(UserRole.ADMIN)
  createThreshold(@Body() dto: CreateThresholdDto, @CurrentUser() user: User) {
    return this.alertsService.createThreshold(dto, user.id);
  }

  @Get('thresholds')
  findAllThresholds(@CurrentUser() user: User) {
    return this.alertsService.findAllThresholds(user.id);
  }

  @Get('thresholds/:id')
  findThreshold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.alertsService.findThreshold(id, user.id);
  }

  @Patch('thresholds/:id')
  @Roles(UserRole.ADMIN)
  updateThreshold(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateThresholdDto,
    @CurrentUser() user: User,
  ) {
    return this.alertsService.updateThreshold(id, dto, user.id);
  }

  @Delete('thresholds/:id')
  @Roles(UserRole.ADMIN)
  removeThreshold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.alertsService.removeThreshold(id, user.id);
  }

  // Crash status
  @Get('crash-status')
  getCrashStatus() {
    return this.crashDetectionService.getCrashStatus();
  }

  // Logs
  @Get('logs')
  findRecentLogs(
    @CurrentUser() user: User,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const pageNum = page ? parseInt(page, 10) : 1;
    const limitNum = limit ? parseInt(limit, 10) : 10;
    return this.alertsService.findRecentLogs(pageNum, limitNum, user.id);
  }

  @Get('logs/threshold/:id')
  findLogsByThreshold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.alertsService.findLogsByThreshold(id, user.id);
  }
}
