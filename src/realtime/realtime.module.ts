import { Global, Module } from '@nestjs/common';
import { ServioGateway } from './servio.gateway.js';

// Global so every feature module can emit realtime events without
// importing this module again. This is infrastructure, not a feature.
@Global()
@Module({
  providers: [ServioGateway],
  exports: [ServioGateway],
})
export class RealtimeModule {}
