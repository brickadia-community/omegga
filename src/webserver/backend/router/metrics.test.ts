import type Omegga from '@omegga/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appRouter } from '.';
import type Database from '../database';
import { PrometheusClient, type PrometheusSeries } from '../prometheus';
import { setContextDeps, type Context } from '../trpc';
import { nameSeries } from './metrics';

const series = (labels: Record<string, string>): PrometheusSeries => ({
  labels,
  samples: [{ time: 1, value: 1 }],
});

describe('nameSeries', () => {
  it('names a lone series after its query, whatever labels it carries', () => {
    // a relabelled scrape target stamps env/job/instance on everything, and
    // naming from those gave every series on a panel the same name
    expect(
      nameSeries([series({ instance: 'server-1', env: 'prod' })], 'up'),
    ).toEqual(['up']);
  });

  it('keeps two single-series queries on one panel distinct', () => {
    const up = nameSeries([series({ instance: 'a', env: 'prod' })], 'up');
    const responsive = nameSeries(
      [series({ instance: 'a', env: 'prod' })],
      'responsive',
    );
    expect([...up, ...responsive]).toEqual(['up', 'responsive']);
  });

  it('names a fanned-out query from the label that actually differs', () => {
    expect(
      nameSeries(
        [
          series({ instance: 'a', env: 'prod', plugin: 'first' }),
          series({ instance: 'a', env: 'prod', plugin: 'second' }),
        ],
        'errors',
      ),
    ).toEqual(['first', 'second']);
  });

  it('prefers the declared legend label when the panel names one', () => {
    expect(
      nameSeries(
        [series({ le: '60' }), series({ le: '+Inf' })],
        'sessions',
        'le',
      ),
    ).toEqual(['60', '+Inf']);
  });

  it('falls back to the query name when a legend label is missing', () => {
    expect(nameSeries([series({ le: '1' }), series({})], 'x', 'le')).toEqual([
      '1',
      'x',
    ]);
  });

  it('falls back when several series differ only by a scrape label', () => {
    // two omeggas answering the same unfiltered query; the names would
    // otherwise be the environment rather than the measurement
    expect(
      nameSeries([series({ env: 'prod' }), series({ env: 'staging' })], 'up'),
    ).toEqual(['up', 'up']);
  });

  it('returns nothing for a query that matched nothing', () => {
    expect(nameSeries([], 'up')).toEqual([]);
  });
});

describe('the dashboard cache', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shares one set of queries, and keeps only so many answers', async () => {
    setContextDeps({
      omegga: {
        config: {
          metrics: { prometheus: { enabled: true, cacheSeconds: 60 } },
        },
      } as unknown as Omegga,
      database: {} as Database,
    });
    const caller = appRouter.createCaller({
      user: { username: 'boss', isOwner: true },
      log: () => {},
      error: () => {},
    } as unknown as Context);
    let queries = 0;
    const answer = async () => {
      queries++;
      return [];
    };
    vi.spyOn(PrometheusClient.prototype, 'query').mockImplementation(answer);
    vi.spyOn(PrometheusClient.prototype, 'queryRange').mockImplementation(
      answer,
    );
    const { dashboards } = await caller.metrics.info();
    const ask = (range: number) =>
      caller.metrics.dashboard({ id: dashboards[0].id, range });

    await ask(3600);
    const once = queries;
    expect(once).toBeGreaterThan(0);
    await Promise.all([ask(7200), ask(7200), ask(7200)]);
    expect(queries).toBe(2 * once);
    await ask(3600);
    expect(queries).toBe(2 * once);

    // enough other ranges push the first one out
    for (let i = 1; i <= 50; i++) await ask(7200 + i);
    queries = 0;
    await ask(3600);
    expect(queries).toBe(once);
  });
});
