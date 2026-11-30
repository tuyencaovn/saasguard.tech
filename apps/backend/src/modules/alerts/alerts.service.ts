import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { AlertThreshold, MetricName, Operator, NotificationChannel } from './entities/alert-threshold.entity';
import { AlertLog, DeliveryStatus } from './entities/alert-log.entity';
import { CreateThresholdDto } from './dto/create-threshold.dto';
import { UpdateThresholdDto } from './dto/update-threshold.dto';

@Injectable()
export class AlertsService {
  constructor(
    @InjectRepository(AlertThreshold)
    private readonly thresholdRepository: Repository<AlertThreshold>,
    @InjectRepository(AlertLog)
    private readonly logRepository: Repository<AlertLog>,
    private readonly configService: ConfigService,
  ) {}

  // Alert log retention in days — ALERT_LOG_RETENTION_DAYS env, defaults to 30.
  getLogRetentionDays(): number {
    return this.configService.get<number>('ALERT_LOG_RETENTION_DAYS', 30);
  }

  // Sensible default "sustained" window per metric when the client omits one:
  // CPU/RAM are spiky, so require 10 minutes continuously; disk fills slowly, so 0.
  private defaultDurationSeconds(metricName: MetricName): number {
    return metricName === MetricName.CPU || metricName === MetricName.RAM ? 600 : 0;
  }

  // Threshold CRUD
  async createThreshold(dto: CreateThresholdDto, userId?: string): Promise<AlertThreshold> {
    const threshold = this.thresholdRepository.create({
      ...dto,
      durationSeconds: dto.durationSeconds ?? this.defaultDurationSeconds(dto.metricName),
      userId,
    });
    return this.thresholdRepository.save(threshold);
  }

  async findAllThresholds(userId: string): Promise<(AlertThreshold & { lastTriggeredAt: Date | null })[]> {
    const thresholds = await this.thresholdRepository.find({
      where: { userId },
      relations: ['user'],
      order: { createdAt: 'DESC' },
    });

    // Get last triggered time for each threshold
    const result = await Promise.all(
      thresholds.map(async (threshold) => {
        const lastLog = await this.logRepository.findOne({
          where: { alertThresholdId: threshold.id },
          order: { triggeredAt: 'DESC' },
        });
        return {
          ...threshold,
          lastTriggeredAt: lastLog?.triggeredAt || null,
        };
      }),
    );

    return result;
  }

  async findEnabledThresholds(): Promise<AlertThreshold[]> {
    return this.thresholdRepository.find({
      where: { enabled: true },
      relations: ['user'],
    });
  }

  // When userId is given, a threshold owned by someone else is reported as
  // not-found (not forbidden) so one owner can't probe for another's rules.
  // The scheduler calls this without a userId to evaluate every rule.
  async findThreshold(id: string, userId?: string): Promise<AlertThreshold> {
    const threshold = await this.thresholdRepository.findOne({
      where: { id },
      relations: ['user'],
    });
    if (!threshold || (userId && threshold.userId !== userId)) {
      throw new NotFoundException('Threshold not found');
    }
    return threshold;
  }

  async updateThreshold(id: string, dto: UpdateThresholdDto, userId?: string): Promise<AlertThreshold> {
    const threshold = await this.findThreshold(id, userId);
    Object.assign(threshold, dto);
    return this.thresholdRepository.save(threshold);
  }

  async removeThreshold(id: string, userId?: string): Promise<void> {
    const threshold = await this.findThreshold(id, userId);
    await this.thresholdRepository.remove(threshold);
  }

  // Alert Logs
  async createLog(
    thresholdId: string,
    metricValue: number,
    sentTo: string,
  ): Promise<AlertLog> {
    const log = this.logRepository.create({
      alertThresholdId: thresholdId,
      metricValue,
      triggeredAt: new Date(),
      sentTo,
      deliveryStatus: DeliveryStatus.PENDING,
    });
    return this.logRepository.save(log);
  }

  async updateLogStatus(
    id: string,
    status: DeliveryStatus,
    errorMessage?: string,
  ): Promise<AlertLog> {
    const log = await this.logRepository.findOne({ where: { id } });
    if (!log) {
      throw new NotFoundException('Alert log not found');
    }
    log.deliveryStatus = status;
    if (errorMessage) {
      log.errorMessage = errorMessage;
    }
    return this.logRepository.save(log);
  }

  async findRecentLogs(page = 1, limit = 10, userId?: string): Promise<{ data: AlertLog[]; total: number; page: number; limit: number; totalPages: number }> {
    const skip = (page - 1) * limit;

    const [data, total] = await this.logRepository.findAndCount({
      where: userId ? { alertThreshold: { userId } } : {},
      relations: ['alertThreshold'],
      order: { triggeredAt: 'DESC' },
      skip,
      take: limit,
    });

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findLogsByThreshold(thresholdId: string, userId?: string): Promise<AlertLog[]> {
    await this.findThreshold(thresholdId, userId); // 404 unless caller owns it
    return this.logRepository.find({
      where: { alertThresholdId: thresholdId },
      order: { triggeredAt: 'DESC' },
    });
  }

  // Check if alert can be sent (cooldown check)
  async canSendAlert(thresholdId: string): Promise<boolean> {
    const threshold = await this.findThreshold(thresholdId);
    const cooldownTime = new Date(Date.now() - threshold.cooldownMs);

    // Check for any recent log (regardless of delivery status)
    const lastLog = await this.logRepository.findOne({
      where: {
        alertThresholdId: thresholdId,
      },
      order: { triggeredAt: 'DESC' },
    });

    if (!lastLog) {
      return true; // No previous log
    }

    // Can send if last log is older than cooldown period
    return lastLog.triggeredAt < cooldownTime;
  }

  // Create default disk thresholds for new users (idempotent)
  async createDefaultThresholds(userId: string): Promise<void> {
    const existing = await this.thresholdRepository.find({
      where: { userId, metricName: MetricName.DISK },
    });
    if (existing.length > 0) return;

    const defaults = [
      {
        metricName: MetricName.DISK,
        operator: Operator.GTE,
        value: 80,
        channels: [NotificationChannel.EMAIL],
        cooldownMs: 3600000, // 1h
      },
      {
        metricName: MetricName.DISK,
        operator: Operator.GTE,
        value: 90,
        channels: [NotificationChannel.EMAIL, NotificationChannel.TELEGRAM],
        cooldownMs: 1800000, // 30min
      },
    ];

    for (const def of defaults) {
      const threshold = this.thresholdRepository.create({ ...def, userId });
      await this.thresholdRepository.save(threshold);
    }
  }

  async cleanupOldLogs(): Promise<number> {
    const retentionDate = new Date();
    retentionDate.setDate(retentionDate.getDate() - this.getLogRetentionDays());

    const result = await this.logRepository.delete({
      triggeredAt: LessThan(retentionDate),
    });
    return result.affected || 0;
  }
}
