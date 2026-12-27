# Plugins

Plugins are located in the `plugins` directory in an omegga config folder.

A plugin is a module that adds functionality to Omegga or a Brickadia server.
An example is the [autosaveez plugin](https://github.com/Meshiest/omegga-autosaveez),
which lets users create and manage autosaves. More can be found in the
#finished-plugins channel of the [discord](https://discord.gg/UcdwTYhS75).

Omegga and plugins are not officially supported by Brickadia and may cease to
function after any update.

## Plugin types

Plugins can be created manually using the file structure described below, or
initialized automatically with `omegga init-plugin`. Follow the prompts and your
plugin will be generated for you.

| `init-plugin` type | Main file | Notes |
| --- | --- | --- |
| [`safe`](safe.md) (default) | `omegga.plugin.js` / `.ts` | The standard Node VM plugin. Runs in a VM inside a worker, so a crash does not take omegga down |
| [`unsafe`](unsafe.md) | `omegga.main.js` / `.ts` | Raw access to internal Omegga APIs, and the ability to crash them |
| [`rpc`](jsonrpc.md) | `omegga_plugin` | Any language that runs from one executable, over JSON-RPC on stdin/stdout |
| `rust` | `omegga_plugin` | An RPC plugin built on the [omegga-rs](https://github.com/voximity/omegga-rs) Rust interface |

Javascript is the easiest of these to develop in. Use JSON RPC to write plugins
in other languages.

Everything below applies to all four.

## Plugin Structure

All plugins are located in a `plugins` directory where you are running Omegga:

- `plugins/myPlugin` - plugin folder (required)
- `plugins/myPlugin/doc.json` - plugin information (required)
- `plugins/myPlugin/plugin.json` - plugin version information, validated with `omegga check` (optional, for now)
- `plugins/myPlugin/setup.sh` - plugin setup script, run after installed by `omegga install` (optional). On Windows, which has no bash, it runs in a built-in bash sandbox: its own commands (`cp`, `rm`, `mkdir`, `sed` and the like) work inside the plugin folder, and any other program on `PATH` runs as itself from there. Writes outside the plugin folder (such as `../../data`) don't reach the disk, and a program run by path (`./target/release/x`) isn't found; call programs by name. This is not a security boundary: those programs run natively with full access.
- `plugins/myPlugin/disable.omegga` - empty file only present if the plugin should be disabled (optional)

Every plugin requires a `doc.json` file to document which briefly describes the plugin and its commands.

### `doc.json` (example)

```json
{
  "name": "My Plugin",
  "description": "Example Plugin",
  "author": "cake",
  "config": {
    "example-text": {
      "description": "This is an example text input",
      "default": "default value",
      "type": "string"
    },
    "example-password": {
      "description": "This is example text input hidden as a password",
      "default": "hidden password value",
      "type": "password"
    },
    "example-number": {
      "description": "This is an example numerical input",
      "default": 5,
      "type": "number"
    },
    "example-bool": {
      "description": "This is an example boolean input",
      "default": false,
      "type": "boolean"
    }
  },
  "commands": [
    {
      "name": "!ping",
      "description": "sends a pong to the sender",
      "example": "!ping foo bar",
      "args": [
        {
          "name": "args",
          "description": "random filler arguments",
          "required": false
        }
      ]
    },
    {
      "name": "!pos",
      "description": "announces player position",
      "example": "!pos",
      "args": []
    }
  ],
  "consoleCommands": [
    {
      "name": "greet",
      "description": "greets a player from the console",
      "example": "/greet cake",
      "args": [
        {
          "name": "player",
          "description": "who to greet",
          "required": true
        }
      ]
    }
  ]
}
```

### Console Commands

`consoleCommands` lists commands for omegga's terminal, in the same shape as `commands`. Typing
`/greet cake` in the terminal sends `consolecmd:greet` to that plugin alone, with the words after
the name as string arguments. The plugin prints its answer with its own `console.log`:

```ts
this.omegga.on('consolecmd:greet', (player: string) => {
  console.log('hello', player);
});
```

Names match without regard to case (the event uses the lowercase name), and a leading `/` on a
name is optional. They show up in `/help` under "Plugin commands" while the plugin is loaded.
Omegga's own terminal commands always win: a plugin declaring one gets a warning when it loads.
When two plugins declare the same command, the one loaded first keeps it and the other is warned.

An unsafe plugin whose commands are only known once it runs can add more with an
`extraConsoleCommands()` method returning the same shape. It is called once, right after `init()`.
Safe and JSON-RPC plugins declare theirs in `doc.json`.

## Plugin Config

![Configuring a plugin from the web UI](../assets/screenshots/plugin-config.png)

This is an example config section of a `doc.json`. The web ui provides an interface for editing these configs.

```json
{
  "config": {
    "example-text": {
      "description": "This is an example text input",
      "default": "default value",
      "type": "string"
    },
    "example-password": {
      "description": "This is example text input hidden as a password",
      "default": "hidden password value",
      "type": "password"
    },
    "example-number": {
      "description": "This is an example numerical input",
      "default": 5,
      "type": "number"
    },
    "example-bool": {
      "description": "This is an example boolean input",
      "default": false,
      "type": "boolean"
    },
    "example-list": {
      "description": "This is an example list input. List type can be string, password, number, or enum",
      "type": "list",
      "itemType": "string",
      "default": ["hello"]
    },
    "example-enum": {
      "description": "This is an example enum/dropdown input",
      "type": "enum",
      "options": ["foo", "bar", "baz", 1, 2, 3],
      "default": "foo"
    },
    "example-enum-list": {
      "description": "This is an example list of enums.",
      "type": "list",
      "itemType": "enum",
      "options": ["foo", "bar", "baz"],
      "default": ["foo"]
    },
    "example-players-list": {
      "description": "This is an example list of players.",
      "type": "players",
      "default": [
        {
          "id": "fa577b9e-f2be-493f-a30a-3789b02ba70b",
          "name": "Aware"
        }
      ]
    },
    "example-role": {
      "description": "This is an example role dropdown",
      "type": "role",
      "default": "Admin"
    }
  }
}
```

That config section would generate the following default config:

```json
{
  "example-text": "default value",
  "example-password": "hidden password value",
  "example-number": 5,
  "example-bool": false,
  "example-list": ["hello"],
  "example-enum": "foo",
  "example-enum-list": ["foo"],
  "example-players-list": [
    { "id": "fa577b9e-f2be-493f-a30a-3789b02ba70b", "name": "Aware" }
  ]
}
```

This is provided to plugins in the constructor or the RPC init function.

## Plugin Launch Options

A plugin can change how the game server is launched with a `launch` block in its `doc.json`.
Omegga reads it from every loaded plugin just before it starts the game, so editing it takes
effect on the next server start; reloading the plugin alone doesn't relaunch the game.

```json
{
  "launch": {
    "wrapper": "bin/run.sh",
    "args": ["-NoRemoteFileAccess"],
    "env": { "MY_LIB": "${pluginDir}/lib/thing.so" }
  }
}
```

- `wrapper` is an executable inside the plugin directory. Omegga runs it as
  `<wrapper> <game command...>` and it must `exec` the command it is given (after any setup).
  With several plugins, the first-loaded plugin's wrapper is outermost.
  It can also be one per system, keyed by node `process.platform` name (`windows`, or
  `win32`, for Windows):
  `"wrapper": { "linux": "bin/run.sh", "windows": "bin/run.exe" }`. A system without
  an entry runs no wrapper, while `args` and `env` still apply. On Windows a wrapper
  must be an `.exe` or `.com`: a `.cmd` or `.bat` file would need `cmd.exe` to run it.
- `args` are appended to the game's command line.
- `env` is added to the game's environment (and its wrappers'). On a conflict, the
  later-loaded plugin wins.
- `crashReports: false` launches the game with crash reporting off, as a plugin that
  changes the game should, so its crashes don't reach Brickadia. Omegga adds the switch
  for the exact game binary, as `server.crashreports: false` does.
- `${pluginDir}` and `${dataDir}` (omegga's `data` directory) are expanded in `args` and `env`.

A wrapper runs native code next to the game, so `launch` is ignored for safe (`node_safe`)
plugins. Invalid blocks are logged and skipped; the server still starts.

## Plugin HTTP Routes

A plugin can answer HTTP requests on omegga's web server: anything under
`/api/v1/plugin/<plugin name>/` goes to the plugin's `http` method (or the `plugin:http` request
for JSON-RPC plugins).

```ts
async http(request: PluginHttpRequest): Promise<PluginHttpResponse | undefined> {
  if (request.method === 'GET' && request.path === '/players')
    return { body: this.omegga.getPlayers().map(p => p.name) };
  // nothing returned: 404
}
```

The request has `method`, `path` (below the plugin's prefix, starting with `/`), `query`,
`headers` (lowercase names), `body` (parsed JSON, the text of a text or form body, or
undefined), `user` and `ip`. The answer has an optional `status` (default 200), `headers` and
`body`: a string goes out as text, anything else as JSON.

By default a request needs a web UI login, and `user` is that user (`{ id, username }`).
A plugin reachable without one sets `http.public` in its `doc.json`, and then checks for itself
who may do what (a shared secret in a header, say); `user` is null for anonymous requests:

```json
{
  "http": { "public": true }
}
```

A POST, PUT, PATCH, or DELETE from another site's page is refused, so a page elsewhere can't act
with a user's login. A public plugin still gets it, with `user` set to null. A GET from another
site, such as a link, does come with the login, so a GET must not change anything. The `cookie`
header is never passed on. A
plugin has 10 seconds to answer (504 after that); a handler that throws answers 500.

## Plugin File

This is an example `plugin.json`, located inside a plugin folder. The plugin file helps omegga know if the plugin is compatible with the current installation. Plugin files can be validated with the `omegga check` command.

```json
{
  "formatVersion": 1,
  "omeggaVersion": ">=0.1.32",
  "emitConfig": "config.json",
  "dependencies": {
    "otherPlugin": "https://github.com/owner/repo",
    "requiredPlugin": { "optional": false },
    "optionalPlugin": { "optional": true, "repo": "https://github.com/owner/repo" }
  },
  "loadPriority": 0,
  "loadBefore": ["pluginToLoadAfterThis"],
  "loadAfter": ["pluginToLoadBeforeThis"],
  "os": ["linux", "windows"]
}
```

- `formatVersion` - indicates the plugin file format version
- `omeggaVersion` - indicates compatible omegga versions ([semver cheatsheet](https://www.npmjs.com/package/semver#user-content-ranges))
- `emitConfig` - optional, a path to a json file where plugin config will be saved to before the plugin starts.
- `dependencies` - optional, declares dependencies on other plugins
  - Can be a string specifying the GitHub repository URL (e.g., `"otherPlugin": "https://github.com/owner/repo"`)
  - Can be an object with optional properties:
    - `optional` - set this to `true` when the plugin works without the dependency
    - `repo` - GitHub repository URL where the dependency can be found (e.g., `"https://github.com/owner/repo"`)
  - Dependencies are automatically loaded before the dependent plugin
  - Omegga doesn't install dependencies. When one is missing, omegga prints a warning with its name (unless it is `optional`) and still loads the plugin, so check that `Omegga.getPlugin(name)` finds it before you use it
- `loadPriority` - optional, numeric priority for load order (lower/negative numbers load earlier, higher/positive numbers load later, undefined loads in the middle)
- `loadBefore` - optional, array of plugin names that should load after this plugin
- `loadAfter` - optional, array of plugin names that should load before this plugin. Names in `loadBefore` and `loadAfter` that aren't installed are ignored
- `os` - optional (omegga 1.24.0+), the systems the plugin runs on: `linux` or `windows` (`win32` works too, as in npm). `!name` excludes one, as in npm's `os` field. Omegga skips a plugin that excludes the system it runs on, `omegga install` refuses it, and on Windows omegga warns about a plugin without this field. At run time, `Omegga.platform` says which system omegga is on (`linux` or `windows`), in every plugin format.

**Note:** Omegga will automatically resolve the correct load order based on dependencies, `loadPriority`, `loadBefore`, and `loadAfter` constraints. If plugins depend on each other in a circle, omegga prints a warning with their names and loads all of them, without part of the order they asked for.

## Plugin Store

All plugins have the capability to get/set values in a very lightweight "database"

The following **asynchronous** methods are provided:

| Method         | Arguments                 | Description                              |
| -------------- | ------------------------- | ---------------------------------------- |
| `store.get`    | key (string)              | Get an object from plugin store          |
| `store.set`    | key (string), value (any) | Store an object in plugin store          |
| `store.delete` | key (string)              | Remove an object from plugin store       |
| `store.wipe`   | _none_                    | Remove all objects from plugin store     |
| `store.count`  | _none_                    | Count number of objects in plugin store  |
| `store.keys`   | _none_                    | Get keys for all objects in plugin store |

### Example usage:

```javascript
// simple add function
async function add() {
  const a = await store.get('foo');
  const b = await store.get('bar');
  await store.set('baz', a + b);
  await store.delete('foo');
  await store.delete('bar');
}

(async () => {
  // store foo and bar in the plugin store
  await Promise.all([store.set('foo', 5), store.set('bar', 2)]);

  // add foo and bar
  await add();

  // baz should be equal to 7
  console.log('assert', (await store.get('baz')) === 7);

  // demo of storing an object
  await store.set('example object', {
    foo: 'you can store objects in the store too',
    bar: "just don't expect it to work with anything recursive (cannot serialize)",
  });
})();
```

For Node Plugins, the `store` is the third argument passed into the constructor. For JSONRPC Plugins, the `"store.get"`/etc. methods can be used.

**JSONRPC Note:** `store.set` has an array of arguments (`[key, value]`)

## Plugin Metrics

Plugins get a `metrics` object as a fourth constructor argument, alongside
`store`. Counters, gauges, and histograms registered on it are exported from
omegga's [metrics endpoint](../metrics.md) as
`omegga_plugin_<plugin>_<metric>`. Handles are returned whether or not the
endpoint is enabled, so no guards are needed.

[Plugin metrics](../metrics.md#plugin-metrics) covers the full API, the RPC
`metrics` notification, and the per-plugin limits.

## Remote Console

When omegga talks to the game through its remote console (always on Windows, and on
Linux with a game build that has it; see `server.console` in the [config](../config.md)),
plugins can wait for what the game answers instead of watching the log for it:

- `Omegga.execCommand(command)` runs a console command and resolves with
  `{ status, value, lines }`: `status` is `ok`, `failed` (an unknown command),
  `unavailable` or `unknownVerb`, and `lines` are the log lines the command caused.
  Unlike `writeln`, nothing else's output is mixed in. `lineInfo` says where each
  line came from: `continuation` is set on the later lines of a message with line
  breaks, which are text of that message (see [Log parsing](../api/log-parsing.md#text-players-control)).
- `Omegga.evalLuau(script)` runs a Luau script in the game. `value` is the
  lines it printed, then its return values separated by tabs, so `print("hi") return 1, 2`
  gives `"hi\n1\t2"`. A script that raises an error answers `failed`, with the error at the
  end of `value`.
- `Omegga.getInstanceInfo()` resolves with the game's state: `state` is
  `starting`, `menu`, `loading` or `world`, with the world file, game port and
  player count once a world is up.
- `Omegga.getConsoleCompletions(text, offset)` lists the console commands and variables
  whose names contain every word of `text`, with their values and help text, 100 at a
  time.

With the stdio console (older game builds on
Linux), or while the server is not running, each of these rejects at once with an error
saying so. Check `Omegga.consoleMode` first if a plugin should work without them.

```js
const { status, lines } = await Omegga.execCommand('br.Server.Status');
const { value } = await Omegga.evalLuau('return 1 + 1'); // '2'
```

All three plugin formats have them: [JSON RPC plugins](jsonrpc.md) call them by the same
names. Safe plugins reach them through their worker like everything else, and need nothing
in `access.json`, which only lists the node modules a plugin can `require`. A safe plugin
could already send the game any console command, and a Luau script runs inside the game,
so neither reaches past what the game itself allows.

## What plugins can reach

- [Omegga API](../api/omegga.md) for the server itself
- [Player API](../api/player.md) for a specific player
- [Events](../api/events.md) for reacting to what happens in game
- [Log parsing](../api/log-parsing.md) for console output omegga does not already parse
- [Plugin metrics](../metrics.md#plugin-metrics) for exporting Prometheus metrics of their own
