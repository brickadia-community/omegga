import type { IPluginCommand, IPluginDocumentation } from '@/plugin';
import {
  Button,
  Dropdown,
  Footer,
  Input,
  ListInput,
  Loader,
  PlayerDropdown,
  RoleDropdown,
  Scroll,
  Toggle,
} from '@components';
import { useHasScope } from '@hooks';
import {
  IconArrowBackUp,
  IconCheck,
  IconMinus,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconRefresh,
} from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useRoute } from 'wouter';
import { Permissions } from '../../permissions';
import { handleGlobalError, trpc } from '../../trpc';
import { createConfigSaver, type ConfigEdit } from './configSaver';

const jsonEq = (a: any, b: any) => {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

export const PluginInspector = () => {
  const [_location, params] = useRoute('/plugins/:id');
  const [plugin, setPlugin] = useState<any | null>(null);
  const [config, setConfig] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(Boolean(plugin?.path));
  const [waiting, setWaiting] = useState(false);
  const [showSave, setShowSave] = useState<Record<string, boolean>>({});
  // the plugins whose settings the server doesn't have
  const [unsaved, setUnsaved] = useState<string[]>([]);

  const canGet = useHasScope(Permissions.PluginGet);
  const canLoad = useHasScope(Permissions.PluginLoad);
  const canUnload = useHasScope(Permissions.PluginUnload);
  const canToggle = useHasScope(Permissions.PluginToggle);
  const canConfig = useHasScope(Permissions.PluginConfig);

  const getQuery = trpc.plugin.get.useQuery(
    { shortPath: params?.id ?? '' },
    { enabled: !!params?.id && canGet },
  );

  const saveConfigRef = useRef<(edit: ConfigEdit) => Promise<boolean>>(
    async () => false,
  );
  const [saver] = useState(() =>
    createConfigSaver(edit => saveConfigRef.current(edit)),
  );
  // an edit still waiting when another plugin is opened is saved right away
  useEffect(() => () => void saver.flush(), [saver, params?.id]);

  useEffect(() => {
    if (getQuery.data) {
      setPlugin(getQuery.data);
      // a refetch must not undo an edit that isn't saved yet
      setConfig(
        saver.pending(getQuery.data.path) ?? getQuery.data.config ?? {},
      );
      setLoading(false);
    } else if (getQuery.isError) {
      setLoading(false);
    }
  }, [getQuery.data, getQuery.isError]);

  const loadMutation = trpc.plugin.load.useMutation();
  const unloadMutation = trpc.plugin.unload.useMutation();
  const toggleMutation = trpc.plugin.toggle.useMutation();
  const configMutation = trpc.plugin.config.useMutation();

  // the buttons stay off until the plugin on screen has done what one asked
  const whileWaiting = async (work: (shortPath: string) => Promise<void>) => {
    if (!params?.id) return;
    setWaiting(true);
    try {
      await work(params.id);
    } catch (err) {
      console.error('request for plugin', params.id, 'failed', err);
    } finally {
      setWaiting(false);
    }
  };
  const loadPlugin = () =>
    whileWaiting(async shortPath => {
      // a plugin gets the config that is saved when it loads
      if (!(await saver.flush(shortPath))) return;
      await loadMutation.mutateAsync({ shortPath });
      await getQuery.refetch();
    });
  const unloadPlugin = () =>
    whileWaiting(async shortPath => {
      await unloadMutation.mutateAsync({ shortPath });
      await getQuery.refetch();
    });
  const reloadPlugin = () =>
    whileWaiting(async shortPath => {
      if (!(await saver.flush(shortPath))) return;
      if (await unloadMutation.mutateAsync({ shortPath }))
        await loadMutation.mutateAsync({ shortPath });
      await getQuery.refetch();
    });
  const togglePlugin = (enabled: boolean) =>
    whileWaiting(async shortPath => {
      await toggleMutation.mutateAsync({ shortPath, enabled });
      await getQuery.refetch();
    });

  const pluginRef = useRef(plugin);
  pluginRef.current = plugin;

  const utils = trpc.useUtils();
  trpc.plugin.onStatus.useSubscription(undefined, {
    enabled: canGet,
    onError: handleGlobalError,
    onData(data) {
      // saving a config shows the cached copy again, so that has to keep up
      utils.plugin.get.setData(
        { shortPath: data.shortPath },
        old => old && { ...old, ...data },
      );
      if (data.shortPath !== pluginRef.current?.path) return;
      setPlugin((prev: any) => ({ ...prev!, ...data }));
    },
  });

  saveConfigRef.current = async ({ shortPath, config, changed }) => {
    // the cached copy is what shows when this plugin is opened again, so it
    // has to have the edit. A refetch that began before the save doesn't
    await utils.plugin.get.cancel({ shortPath });
    utils.plugin.get.setData({ shortPath }, old => old && { ...old, config });

    const ok = await configMutation
      .mutateAsync({ shortPath, config })
      .catch(() => false);
    if (!ok) {
      console.error('could not save the config of', shortPath);
      // keep the edit on screen, but load the plugin again the next time
      utils.plugin.get.invalidate({ shortPath }, { refetchType: 'none' });
      setUnsaved(old => [...new Set([...old, shortPath])]);
      return false;
    }
    setUnsaved(old => old.filter(path => path !== shortPath));
    if (pluginRef.current?.path !== shortPath) return true;
    setShowSave(changed);
    setTimeout(() => setShowSave({}));
    return true;
  };

  const updateConfig = (key: string, value: any) => {
    if (!plugin || !config) return;
    // the plugin on screen, which is not the one in the URL while that loads
    setConfig(saver.edit(plugin.path, config, key, value));
  };

  return (
    <div className="plugin-view">
      <Loader active={loading} size="huge">
        Loading Plugin
      </Loader>
      <div className="plugin-info">
        {!loading && plugin && (
          <Scroll>
            <div className="stats">
              <div className="stat">
                <b data-tooltip="Plugin name">Name:</b> {plugin.name}
              </div>
              <div className="stat">
                <b data-tooltip="Plugin creator">Author:</b>{' '}
                {plugin.documentation?.author ?? 'unknown'}
              </div>
              <div className="stat">
                <b>Description:</b>{' '}
                {plugin.documentation?.description ?? 'none'}
              </div>
              <div className="stat">
                <b data-tooltip="The folder this plugin runs in">Folder:</b>{' '}
                {plugin.path}
              </div>
              <div className="stat">
                <b data-tooltip="The type of plugin this is">Format:</b>{' '}
                {plugin.format}
              </div>
              <div className="stat">
                <b data-tooltip="Number of objects in the plugin's storage">
                  Stored Objects:
                </b>{' '}
                {plugin.objCount}
              </div>
              <div className="stat">
                <b data-tooltip="Plugin can be started">Enabled:</b>{' '}
                {plugin.isEnabled ? 'Yes' : 'No'}
              </div>
              <div className="stat">
                <b data-tooltip="Plugin is running">Loaded:</b>{' '}
                {plugin.isLoaded ? 'Yes' : 'No'}
              </div>
            </div>
            <div
              className="section-header"
              data-tooltip="Ways to configure the plugin. Changes take place the next time a plugin is loaded."
            >
              Configs
            </div>
            <div className="option-list">
              {unsaved.includes(plugin.path) && (
                <div className="option-item">
                  <b className="option-name" role="alert">
                    These settings could not be saved. Edit one, or press Load
                    or Reload, to try again.
                  </b>
                </div>
              )}
              {Object.keys(plugin.documentation.config ?? {}).length === 0 && (
                <div className="option-item">
                  <i className="option-name">None</i>
                </div>
              )}
              {Object.entries(
                (plugin.documentation.config ??
                  {}) as IPluginDocumentation['config'],
              ).map(([c, conf]) => (
                <div className="option-item config" key={c}>
                  <div className="option-input">
                    <div
                      className="option-label"
                      data-tooltip={conf.description}
                    >
                      {c}
                      <span
                        className={`saved-note ${showSave[c] ? 'show' : ''}`}
                      >
                        SAVED <IconCheck size="20" />
                      </span>
                    </div>
                    <div className="option-value">
                      {['string', 'password', 'number'].includes(conf.type) && (
                        <Input
                          type={
                            conf.type === 'string'
                              ? 'text'
                              : (conf.type as 'password' | 'number')
                          }
                          disabled={!canConfig}
                          value={config[c] as string | number}
                          onChange={value => updateConfig(c, value)}
                        />
                      )}
                      {conf.type === 'list' && (
                        <ListInput
                          options={'options' in conf ? conf.options : undefined}
                          type={conf.itemType}
                          disabled={!canConfig}
                          value={config[c] as (string | number)[]}
                          onChange={value => updateConfig(c, value)}
                        />
                      )}
                      {conf.type === 'players' && (
                        <PlayerDropdown
                          disabled={!canConfig}
                          value={config[c] as { id: string; name: string }[]}
                          onChange={value => updateConfig(c, value)}
                        />
                      )}
                      {conf.type === 'role' && (
                        <RoleDropdown
                          disabled={!canConfig}
                          value={config[c] as string}
                          onChange={value => updateConfig(c, value)}
                        />
                      )}
                      {conf.type === 'enum' && (
                        <Dropdown
                          options={conf.options}
                          disabled={!canConfig}
                          value={config[c] as string}
                          onChange={value => updateConfig(c, value)}
                        />
                      )}
                      {conf.type === 'boolean' && (
                        <Toggle
                          disabled={!canConfig}
                          value={config[c] as boolean}
                          onChange={value => updateConfig(c, value)}
                        />
                      )}
                      {canConfig && !jsonEq(conf.default, config[c]) && (
                        <IconArrowBackUp
                          onClick={() => updateConfig(c, conf.default)}
                          className="reset-button"
                          data-tooltip="Reset to default value"
                        />
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div
              className="section-header"
              data-tooltip="Ways to control the plugin"
            >
              Commands
            </div>
            <div className="option-list">
              {(plugin.documentation.commands ?? []).length === 0 && (
                <div className="option-item">
                  <i className="option-name">None</i>
                </div>
              )}
              {((plugin.documentation.commands || []) as IPluginCommand[]).map(
                c => (
                  <div className="option-item" key={c.name}>
                    <div className="option-name" data-tooltip={c.description}>
                      {c.name}
                    </div>
                    <div className="option-args">
                      {(c.args || []).map(a => (
                        <div
                          key={a.name}
                          className={`option-arg ${
                            a.required ? 'required' : ''
                          }`}
                          data-tooltip={
                            (a.required ? '(required) ' : '') + a.description
                          }
                        >
                          {a.name}
                        </div>
                      ))}
                    </div>
                  </div>
                ),
              )}
            </div>
          </Scroll>
        )}
      </div>
      <Footer attached>
        {canLoad && plugin?.isEnabled && !plugin.isLoaded && (
          <Button
            main
            disabled={waiting}
            data-tooltip="Start the plugin"
            onClick={() => loadPlugin()}
          >
            <IconPlayerPlay />
            Load
          </Button>
        )}
        {canLoad && canUnload && plugin?.isEnabled && plugin.isLoaded && (
          <Button
            warn
            data-tooltip="Stop, then start the plugin"
            disabled={waiting}
            onClick={() => reloadPlugin()}
          >
            <IconRefresh />
            Reload
          </Button>
        )}
        <span style={{ flex: 1 }} />
        {canUnload && plugin?.isEnabled && plugin.isLoaded && (
          <Button
            error
            disabled={waiting}
            data-tooltip="Stop the plugin"
            onClick={() => unloadPlugin()}
          >
            <IconPlayerStop />
            Unload
          </Button>
        )}
        {canToggle && plugin && !plugin?.isEnabled && (
          <Button
            main
            data-tooltip="Allow the plugin to be started"
            disabled={waiting}
            onClick={() => togglePlugin(true)}
          >
            <IconPlus />
            Enable
          </Button>
        )}
        {canToggle && plugin?.isEnabled && !plugin.isLoaded && (
          <Button
            error
            data-tooltip="Prevent the plugin from being started"
            disabled={waiting}
            onClick={() => togglePlugin(false)}
          >
            <IconMinus />
            Disable
          </Button>
        )}
      </Footer>
    </div>
  );
};
