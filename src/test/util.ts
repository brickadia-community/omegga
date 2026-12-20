import Omegga from '@omegga/server';

/**
 * An Omegga with no auth, web server, or plugins. The crash handlers its
 * constructor adds to the process are taken off again, so tests that make
 * many of them don't pile up listeners or stop on another test's error.
 */
export const mockOmegga = () => {
  const rejections = new Set(process.listeners('unhandledRejection'));
  const exceptions = new Set(process.listeners('uncaughtException'));
  const omegga = new Omegga(
    process.cwd(),
    { server: { port: 7777 } },
    { noauth: true, noweb: true, noplugin: true },
  );
  for (const listener of process.listeners('unhandledRejection'))
    if (!rejections.has(listener)) process.off('unhandledRejection', listener);
  for (const listener of process.listeners('uncaughtException'))
    if (!exceptions.has(listener)) process.off('uncaughtException', listener);
  return omegga;
};
