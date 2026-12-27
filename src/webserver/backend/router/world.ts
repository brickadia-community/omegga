import { readBrdbMeta } from '@util/brdb';
import { nameInDir } from '@util/file';
import { z } from 'zod/v4';
import { ScopeName } from '../scopes';
import { getContextDeps, protectedProcedure, router } from '../trpc';
import { worldNameError } from '../worldName';

/** a world name that is safe to put in a console command */
const worldName = z.string().superRefine((name, ctx) => {
  const message = worldNameError(name);
  if (message) ctx.addIssue({ code: 'custom', message });
});

export const worldRouter = router({
  world: router({
    list: protectedProcedure(ScopeName.WorldList).query(() => {
      const { omegga } = getContextDeps();
      return omegga
        .getWorlds()
        .map(world => nameInDir(omegga.worldPath, world, '.brdb'));
    }),

    revisions: protectedProcedure(ScopeName.WorldRevisions)
      .input(z.object({ world: worldName }))
      .query(async ({ input }) => {
        const { omegga } = getContextDeps();
        try {
          return (
            (await omegga.getWorldRevisions(input.world))?.map(
              ({ date, ...r }) => ({ ...r, date: date.getTime() }),
            ) ?? null
          );
        } catch (_err) {
          return null;
        }
      }),

    meta: protectedProcedure(ScopeName.WorldMeta)
      .input(z.object({ world: worldName }))
      .query(async ({ input, ctx }) => {
        const { omegga } = getContextDeps();
        try {
          const path = omegga.getWorldPath(input.world);
          if (!path) return null;
          return readBrdbMeta(path);
        } catch (err) {
          ctx.error('Error while getting world meta', err);
          return null;
        }
      }),

    next: protectedProcedure(ScopeName.WorldNext).query(() => {
      const { omegga } = getContextDeps();
      // the frontend expects the world name, not the {source, file} pair
      return omegga.getNextWorld()?.file ?? null;
    }),

    active: protectedProcedure(ScopeName.WorldActive).query(() => {
      const { omegga } = getContextDeps();
      return omegga.getActiveWorld();
    }),

    load: protectedProcedure(ScopeName.WorldLoad)
      .input(
        z.object({
          world: worldName,
          revision: z.number().optional(),
        }),
      )
      .mutation(async ({ input, ctx }) => {
        const { omegga } = getContextDeps();
        const { log, error } = ctx;
        try {
          let res = false;
          if (input.revision) {
            log(
              'Loading world revision',
              input.revision,
              'of',
              input.world.yellow,
            );
            res = await omegga.loadWorldRevision(input.world, input.revision);
          } else {
            log('Loading world', input.world.yellow);
            res = await omegga.loadWorld(input.world);
          }
          if (res) log('World loaded successfully');
          else log('World load failed');
          return res;
        } catch (err) {
          error('Error while loading world', err);
          return false;
        }
      }),

    use: protectedProcedure(ScopeName.WorldUse)
      .input(
        z.object({
          world: worldName.optional(),
        }),
      )
      .mutation(async ({ input, ctx }) => {
        const { omegga } = getContextDeps();
        const { log, error } = ctx;
        try {
          const ok = omegga.setActiveWorld(input.world || null);
          if (ok) log('Set default world to', (input.world || 'none').yellow);
          return ok;
        } catch (err) {
          error('Error while using world', err);
          return false;
        }
      }),

    create: protectedProcedure(ScopeName.WorldCreate)
      .input(
        z.object({
          name: worldName,
          level: z
            .enum(['Plate', 'Space', 'Studio', 'Peaks', 'Wilds'])
            .optional(),
        }),
      )
      .mutation(async ({ input, ctx }) => {
        const { omegga } = getContextDeps();
        const { log, error } = ctx;
        try {
          log(
            'Creating new world',
            input.name.yellow,
            'with level',
            input.level?.yellow || 'Plate',
          );
          const res = await omegga.createEmptyWorld(input.name, input.level);
          if (res) log('World created successfully');
          else log('World creation failed');
          return res;
        } catch (err) {
          error('Error while creating world', err);
          return false;
        }
      }),

    save: protectedProcedure(ScopeName.WorldSave)
      .input(
        z
          .object({
            name: worldName.optional(),
          })
          .optional()
          .default({}),
      )
      .mutation(async ({ input, ctx }) => {
        const { omegga } = getContextDeps();
        const { log, error } = ctx;
        try {
          let res = false;
          if (input.name) {
            log('Saving world as', input.name.yellow);
            res = await omegga.saveWorldAs(input.name);
          } else {
            log('Saving current world');
            res = await omegga.saveWorld();
          }
          if (res) log('World saved successfully');
          else log('World save failed');
          return res;
        } catch (err) {
          error('Error while saving world', err);
          return false;
        }
      }),
  }),
});
