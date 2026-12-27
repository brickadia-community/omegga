import type { IServerStatus } from '@/plugin';
import EventEmitter from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Webserver from './index';
import setupMetrics from './metrics';

vi.mock('@/logger', () => ({
  default: { verbose: () => {}, logp: () => {}, error: () => {} },
}));

describe('the heartbeat', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('does not bring back the status of a server that was stopped during a restart', async () => {
    const status = {
      time: 48 * 60 * 60_000,
      bricks: 1,
      players: [{ id: 'someone', address: '' }],
    } as unknown as IServerStatus;
    const omegga = Object.assign(new EventEmitter(), {
      path: process.cwd(),
      started: true,
      stopping: false,
      config: {},
      getServerStatus: async () => status,
      broadcast: () => {},
    });
    const server = {
      omegga,
      database: {
        getAutoRestartConfig: async () => ({
          maxUptimeEnabled: true,
          maxUptime: 24,
          announcementEnabled: true,
        }),
        addChatLog: async () => ({}),
        updatePlayerPunchcard: async () => {},
        addHeartbeat: async () => {},
      },
    } as unknown as Webserver;
    setupMetrics(server);
    try {
      // the countdown of a restart has begun
      await vi.advanceTimersByTimeAsync(70_000);
      expect(server.lastReportedStatus).toBe(status);

      omegga.started = false;
      omegga.emit('server:stopped');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.lastReportedStatus).toBeNull();
    } finally {
      clearInterval(server.serverStatusInterval);
    }
  });
});
