import { debounce } from '@utils';

export type PluginConfig = Record<string, any>;

export interface ConfigEdit {
  /** the plugin that was edited, which may not be the one on screen anymore */
  shortPath: string;
  /** its whole config, since that is what the server stores */
  config: PluginConfig;
  /** the settings that were edited */
  changed: Record<string, boolean>;
}

/**
 * Holds config edits until typing pauses, then saves them together. An edit
 * keeps the plugin and config it was made on, so it can't end up in another
 * plugin that is opened before it is sent. Saves go one at a time, in order.
 *
 * `save` answers whether the server has the edit. One that failed goes back to
 * waiting, and is sent again with the next edit or flush, of any plugin.
 */
export function createConfigSaver(
  save: (edit: ConfigEdit) => Promise<boolean>,
  wait = 500,
) {
  // at most one for each plugin
  const waiting = new Map<string, ConfigEdit>();
  // edits that were sent, until the server has them
  const sent: ConfigEdit[] = [];
  let saved: Promise<void> = Promise.resolve();

  const run = async (edit: ConfigEdit) => {
    // one save that fails must not hold up the next
    const ok = await save(edit).catch(() => false);
    sent.splice(sent.indexOf(edit), 1);
    // a later edit of the same plugin has this one in it
    if (!ok && !pending(edit.shortPath)) waiting.set(edit.shortPath, edit);
  };
  const send = () => {
    const edits = [...waiting.values()];
    waiting.clear();
    for (const edit of edits) {
      sent.push(edit);
      saved = sent.length > 1 ? saved.then(() => run(edit)) : run(edit);
    }
  };
  const sendLater = debounce(send, wait);

  /**
   * Save what is waiting now, for when its plugin leaves the screen or loads
   * again. Resolves to whether the server has every edit of the plugin so far,
   * or of all plugins without one.
   */
  const flush = async (shortPath?: string) => {
    sendLater.cancel();
    send();
    await saved;
    return shortPath === undefined ? waiting.size === 0 : !pending(shortPath);
  };

  /** the config of a plugin's unsaved edits, if it has any */
  const pending = (shortPath: string) =>
    (
      waiting.get(shortPath) ??
      sent.filter(edit => edit.shortPath === shortPath).at(-1)
    )?.config;

  /** change one setting of the config on screen; returns the new config */
  const edit = (
    shortPath: string,
    shown: PluginConfig,
    key: string,
    value: unknown,
  ) => {
    const before = waiting.get(shortPath);
    if (!before && waiting.size > 0) void flush();
    const config = { ...(before?.config ?? shown), [key]: value };
    const changed = { ...before?.changed, [key]: true };
    waiting.set(shortPath, { shortPath, config, changed });
    sendLater();
    return config;
  };

  return { edit, flush, pending };
}
