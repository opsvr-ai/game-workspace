import { Module, forwardRef } from '@nestjs/common';
import { WsModule } from '../ws/ws.module';
import { PrismaService } from '../prisma/prisma.service';
import { CompanionsService } from './companions.service';
import { CompanionsController } from './companions.controller';
import { PublicOrderWechatsController } from './public-order-wechats.controller';
import { OrderCsQrController } from './order-cs-qr.controller';
import { SessionShotsController } from './session-shots.controller';
import { RestingMonitorService } from './resting-monitor.service';
import { CompanionRevenueService } from './companion-revenue.service';
import { CompanionAttendanceService } from './companion-attendance.service';
import { AttendancePunchSweepService } from './attendance-punch-sweep.service';
import { CompanionWechatService } from './companion-wechat.service';
import { CompositeService } from './composite.service';
import { CustomerBaselineService } from './customer-baseline.service';
import { ExcellenceService } from './excellence.service';
import { CustomerProfitService } from './customer-profit.service';
import { RecruitmentService } from './recruitment.service';
import { CompanionStatusSweepService } from './companion-status-sweep.service';
import { VoiceTtsService } from './voice-tts.service';
import { ChatModule } from '../chat/chat.module';
import { StudiosModule } from '../studios/studios.module';

@Module({
  imports: [forwardRef(() => WsModule), ChatModule, StudiosModule],
  controllers: [CompanionsController, SessionShotsController, PublicOrderWechatsController, OrderCsQrController],
  providers: [
    CompanionsService,
    PrismaService,
    RestingMonitorService,
    CompanionRevenueService,
    CompanionAttendanceService,
    AttendancePunchSweepService,
    CompanionWechatService,
    CompositeService,
    CustomerBaselineService,
    ExcellenceService,
    CustomerProfitService,
    RecruitmentService,
    CompanionStatusSweepService,
    VoiceTtsService,
  ],
  exports: [CompanionsService, CompositeService, CustomerBaselineService, ExcellenceService],
})
export class CompanionsModule {}
