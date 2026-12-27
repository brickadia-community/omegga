import Logger from '@/logger';
import {
  collectUtilization,
  primeUtilization,
} from '@/metrics/collectors/host';
import { type AutoRestartConfig, type IServerStatus } from '@/plugin';
import soft from '@/softconfig';
import {
  clearLastSteamUpdateCheck,
  getLastSteamUpdateCheck,
  hasSteamUpdate,
  steamcmdDownloadGame,
} from '@/updater/steam';
import { background, backgroundHandler } from '@util/async';
import { serverEvents } from './events';
import type Webserver from './index';
import type { IStoreAutoRestartConfig } from './types';

// re-exported for the tRPC router, which reads utilization for the web UI
export { getLastUtilization } from '@/metrics/collectors/host';

const error = (...args: unknown[]) => Logger.error(...args);
let lastRestart = 0;

const sleep = (t: number) => new Promise(resolve => setTimeout(resolve, t));

export default function (server: Webserver) {
  const { database, omegga } = server;

  // Prime the counters and take an initial snapshot so queries return data
  // immediately rather than computing a delta from zero (host uptime).
  primeUtilization(omegga.path);

  // server status is checked every minute
  clearInterval(server.serverStatusInterval);
  // heartbeat happens every 60 seconds
  let empties = 0;

  // last heartbeat hour
  let lastHour = -1;
  // players that have joined in the last hour
  let hourlyPlayers: string[] = [];

  const exitOnStop = () => {
    if (omegga.stopping || !omegga.started)
      throw new Error('Omegga is already closing');
  };

  async function restartServer(
    config: IStoreAutoRestartConfig,
    update?: boolean,
  ) {
    lastRestart = Date.now();
    const iconfig: AutoRestartConfig = {
      players: config.playersEnabled,
      announcement: config.announcementEnabled,
      saveWorld: config.saveWorld,
    };
    omegga.emit('autorestart', iconfig);
    await sleep(1000);
    exitOnStop();

    const action = update ? 'Updating' : 'Restarting';

    if (config.announcementEnabled) {
      background(
        'Failed to log restart announcement',
        database.addChatLog('server', {}, action + ' in 30 seconds...'),
      );
      Logger.logp(action + ' in 30 seconds...');
      const announce = (t: number) =>
        omegga.broadcast(
          `<size="20">${action} in <b><color="ffffbb">${t} second${
            t !== 1 ? 's' : ''
          }</></></>`,
        );
      announce(30);
      await sleep(15000);
      announce(15);
      await sleep(10000);
      announce(5);
      await sleep(1000);
      announce(4);
      await sleep(1000);
      announce(3);
      await sleep(1000);
      announce(2);
      await sleep(1000);
      announce(1);
      await sleep(1000);
    }

    exitOnStop();

    await omegga.saveServer(iconfig);

    Logger.logp(action + '...');
    background(
      'Failed to log restart',
      database.addChatLog('server', {}, action + ' server...'),
    );
    if (update && omegga.config.__STEAM) {
      Logger.logp('Stopping server for auto-update...');
      await omegga.stop();
      Logger.logp('Downloading update...');
      try {
        await steamcmdDownloadGame({
          steambeta: omegga.config.server?.steambeta,
          steambetaPassword: omegga.config.server?.steambetaPassword,
        });
      } catch (e) {
        error('An error occurred while downloading the update:', e);
      }
      Logger.logp('Starting server after update...');
      await omegga.start();
    } else {
      await omegga.restartServer();
    }
  }

  async function checkAutoRestart(status: IServerStatus) {
    const now = new Date();
    const currHour = now.getHours();
    const currMinute = now.getMinutes();

    /// skip restart check if we sent restart command within 5 minutes
    if (lastRestart > now.getTime() - 5 * 60 * 1000) {
      Logger.verbose('Skipping autorestart');
      return;
    }

    const config = await database.getAutoRestartConfig();
    Logger.verbose('Autorestart check', config);

    const uptimeMinutes = Math.floor(status.time / 1000 / 60);
    const uptimeHours = Math.floor(uptimeMinutes / 60);

    if (config.maxUptimeEnabled && uptimeHours >= config.maxUptime) {
      Logger.verbose('Restarting due to max uptime');
      return await restartServer(config);
    }

    if (
      config.emptyUptimeEnabled &&
      uptimeHours >= config.emptyUptime &&
      status.players.length === 0
    ) {
      Logger.verbose('Restarting due to max empty uptime');
      return await restartServer(config);
    }

    if (
      config.dailyHourEnabled &&
      currHour === config.dailyHour &&
      uptimeMinutes > currMinute
    ) {
      Logger.verbose('Restarting due to daily schedule');
      return await restartServer(config);
    }

    const lastCheck = getLastSteamUpdateCheck();
    if (omegga.config.__STEAM && config.autoUpdateEnabled) {
      const now = Date.now();
      if (
        !lastCheck.result &&
        now - lastCheck.attempt < config.autoUpdateIntervalMins * 60 * 1000
      ) {
        Logger.verbose(
          `Skipping auto update check, last check was ${Math.floor(
            (now - lastCheck.attempt) / 1000 / 60,
          )} minutes ago`,
        );
        return;
      }
      Logger.verbose('Checking for steam update');
      const hasUpdate = await hasSteamUpdate(omegga.config.server?.steambeta);
      if (hasUpdate) {
        clearLastSteamUpdateCheck();
        return await restartServer(config, true);
      }
      Logger.verbose('No steam update found');
    }
  }

  server.lastReportedStatus = null;
  omegga.on('server:stopped', () => {
    server.lastReportedStatus = null;
  });
  server.serverStatusInterval = setInterval(async () => {
    if (!omegga.started) return;
    try {
      // get the server status
      const status = await omegga.getServerStatus();
      if (!status) return;

      // send the unaltered status to the frontend via serverEvents. The check
      // below can wait through a whole restart, which this is too old for
      server.lastReportedStatus = status;
      serverEvents.emit('heartbeat', status);

      try {
        await checkAutoRestart(status);
      } catch (err) {
        error('Error in autorestart check', err);
      }

      // get players by id
      const players = status.players.map(p => p.id);

      // collect and emit system utilization metrics
      serverEvents.emit('utilization', collectUtilization(omegga.path));
      try {
        omegga.emit('metrics:heartbeat', status);
      } catch (e) {
        // prevent the omegga callback handlers from crashing this
        error('Error in heartbeat emit', e);
      }

      // stop recording metrics after 3 empty server statuses
      if (
        players.length === 0 &&
        ++empties > soft.METRIC_EMPTIES_BEFORE_PAUSE
      ) {
        return;
      }

      const now = new Date();
      const hour = now.getUTCHours();
      // check if it's a new hour (for punchcard unique player tracking)
      if (hour !== lastHour) {
        lastHour = hour;
        hourlyPlayers = [];
      }

      // find all the players unique to this hour
      const newPlayers = players.filter(p => !hourlyPlayers.includes(p));
      if (newPlayers.length > 0) {
        // update the punchcard
        await database.updatePlayerPunchcard(newPlayers.length);
        // mark those players as previously joined players
        hourlyPlayers.push(...newPlayers);
      }

      // server is not empty, reset the counter
      empties = 0;

      const data = {
        // number of bricks
        bricks: status.bricks,
        // unique players by id
        players: players.filter((p, i) => players.indexOf(p) === i),
        // addresses by player id
        ips: Object.fromEntries(status.players.map(p => [p.id, p.address])),
      };

      // hand the server status off to the database
      await database.addHeartbeat(data);
    } catch (e) {
      // probably an issue getting server status
      error('Server Not Responding...', e);
    }
  }, soft.METRIC_HEARTBEAT_INTERVAL);

  // chat events
  omegga.on(
    'chat',
    backgroundHandler('Failed to log chat', async (name, message) => {
      const p = omegga.getPlayer(name);
      // the player may have left before the chat event was handled
      if (!p) return;
      const user = {
        id: p.id,
        name,
        displayName: p.displayName,
        color: p.getNameColor(),
      };

      // tell web users about a chat message
      serverEvents.emit(
        'chat',
        await database.addChatLog('msg', user, message),
      );
    }),
  );

  // player leave events
  omegga.on(
    'leave',
    backgroundHandler(
      'Failed to log leave',
      async ({ id, name, displayName }) => {
        // update realtime player count subscribers (the player has already been
        // removed from omegga.players by the time 'leave' fires)
        serverEvents.emit('playerCount', omegga.players.length);

        // tell web users a player left
        serverEvents.emit(
          'chat',
          await database.addChatLog('leave', { id, name, displayName }),
        );
      },
    ),
  );

  // player join events
  omegga.on(
    'join',
    backgroundHandler(
      'Failed to log join',
      async ({ id, name, displayName }) => {
        // add the visit to the database
        const isFirst = await database.addVisit({ id, name, displayName });

        // update realtime player count subscribers (the awaited DB call above means
        // omegga.players has been pushed to by the time we read it here)
        serverEvents.emit('playerCount', omegga.players.length);

        // tell web users a player joined (and if it's their first time joining)
        serverEvents.emit(
          'chat',
          await database.addChatLog('join', {
            id,
            name,
            displayName,
            ...(isFirst ? { isFirst } : {}),
          }),
        );
      },
    ),
  );

  // tell web users plugin status
  omegga.on(
    'plugin:status',
    (
      shortPath: string,
      info: { name: string; isLoaded: boolean; isEnabled: boolean },
    ) => {
      serverEvents.emit('plugin', { shortPath, ...info });
    },
  );

  // server status events
  omegga.on('start', () =>
    serverEvents.emit('serverStatus', {
      started: true,
      starting: false,
      stopping: false,
    }),
  );
  omegga.on('server:starting', () =>
    serverEvents.emit('serverStatus', {
      started: false,
      starting: true,
      stopping: false,
    }),
  );
  omegga.on('mapchange', () =>
    serverEvents.emit('serverStatus', {
      started: true,
      starting: false,
      stopping: false,
    }),
  );
  omegga.on('server:stopped', () => {
    serverEvents.emit('serverStatus', {
      started: false,
      starting: false,
      stopping: false,
    });
    // a stopped server has no players - reset the realtime count to 0.
    // ('server:stopped' fires before omegga.players is cleared, so emit 0
    // explicitly rather than reading the still-stale length)
    serverEvents.emit('playerCount', 0);
  });
  omegga.on('server:stopping', () =>
    serverEvents.emit('serverStatus', {
      started: true,
      starting: false,
      stopping: true,
    }),
  );
}
