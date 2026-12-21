import { uncategorizedText } from '@omegga/logLine';
import Player from '@omegga/player';
import { type MatchGenerator } from './types';

const join: MatchGenerator<Player> = omegga => {
  // the user fields of recent auth blocks, newest last. A join logs one block:
  //   LogServerList: Auth payload valid. Result:
  //   LogServerList: UserName: / DisplayName: / UserId: / HandleId:
  //   (other lines)
  //   LogNet: Join succeeded: <DisplayName>
  // or, on newer builds, one line in place of the LogServerList block:
  //   LogGameMode: Auth payload valid: user <UserName> (<DisplayName>), id <UserId>, handle <HandleId>.
  // Either name in that line may have spaces and parentheses in it, so the
  // line keeps both as one `Names` text, split once `Join succeeded` gives
  // the display name.
  // Grouping by the block rather than the frame counter works without the
  // `[date][counter]` prefix, which remote console lines don't have.
  type JoinFields = Partial<
    Record<'UserName' | 'UserId' | 'DisplayName' | 'HandleId' | 'Names', string>
  >;
  // the user name of a block for the display name `Join succeeded` logged,
  // or null when the block is someone else's
  const userNameFor = (j: JoinFields, displayName: string) => {
    if (j.UserId == null) return null;
    if (j.Names == null)
      return j.DisplayName === displayName ? (j.UserName ?? null) : null;
    const suffix = ` (${displayName})`;
    if (!j.Names.endsWith(suffix) || j.Names.length === suffix.length)
      return null;
    return j.Names.slice(0, -suffix.length);
  };
  const userJoinInfo: JoinFields[] = [];
  const MAX_PENDING_JOINS = 32;
  const startBlock = () => {
    const block: JoinFields = {};
    userJoinInfo.push(block);
    if (userJoinInfo.length > MAX_PENDING_JOINS) userJoinInfo.shift();
    return block;
  };

  // username + id to get player state and controller
  const joiningPlayers: {
    displayName: string;
    name: string;
    id: string;
    state?: string;
    controller?: string;
  }[] = [];

  // patterns to match PlayerState and PlayerController objects in GetAll
  // commands. An object path has no spaces, so a value with a fake path in
  // it (a display name another GetAll prints) is not read as one
  const stateRegExp =
    /^\d+\) BP_PlayerState_C \S*?PersistentLevel\.(?<state>BP_PlayerState_C_\d+)\.UserName = (?<name>.+)$/;
  const controllerRegExp =
    /^\d+\) BP_PlayerState_C \S*?PersistentLevel\.(?<state>BP_PlayerState_C_\d+)\.Owner = \S*?BP_PlayerController_C'\S*?:PersistentLevel\.(?<controller>BP_PlayerController_C_\d+)'/;

  return {
    // listen for join events and wait for PlayerController info
    pattern(line, logMatch, info) {
      if (logMatch?.groups) {
        const { generator, data } = logMatch.groups;

        // LogServerList includes the new user information
        if (generator === 'LogServerList') {
          if (data === 'Auth payload valid. Result:') {
            startBlock();
            return;
          }

          // match on username or user id
          const match = data.match(
            /^(?<field>UserName|UserId|DisplayName|HandleId): (?<value>.+)$/,
          );
          if (!match?.groups) return;

          // a field the current block already has starts the next one
          const field = match.groups.field as keyof JoinFields;
          let joinData = userJoinInfo[userJoinInfo.length - 1];
          if (!joinData || joinData[field] != null) joinData = startBlock();
          joinData[field] = match.groups.value;

          // newer builds log the whole block as one line. The ids end the
          // line, so names with parentheses or commas in them still parse
        } else if (generator === 'LogGameMode') {
          const match = data.match(
            /^Auth payload valid: user (?<Names>.+\)), id (?<UserId>[0-9a-fA-F-]{36}), handle (?<HandleId>[0-9a-fA-F-]{36})\.$/,
          );
          if (!match?.groups) return;
          Object.assign(startBlock(), match.groups);

          // LogNet lets us know the player successfully joined
        } else if (generator === 'LogNet') {
          // find which player joined
          const match = data.match(/^Join succeeded: (.+)$/);

          // the newest block for this player
          // TODO: [BRICKADIA] display name used here instead of username...
          // (a reverse find: the frontend's lib predates Array.findLast)
          const displayName = match?.[1];
          const joinData =
            displayName != null
              ? [...userJoinInfo]
                  .reverse()
                  .find(j => userNameFor(j, displayName) != null)
              : undefined;
          const name =
            joinData && displayName != null
              ? userNameFor(joinData, displayName)
              : null;
          if (joinData?.UserId != null && displayName != null && name) {
            // remove that player from our buffer
            userJoinInfo.splice(userJoinInfo.indexOf(joinData), 1);

            // found joined player, now we need to find the BRPlayerState
            joiningPlayers.push({ displayName, name, id: joinData.UserId });

            // get the state of all players so we can determine which is this player
            // TODO: maybe also use the ReplicatedJoinTime, which matches the time for these logs
            omegga.writeln('GetAll BRPlayerState UserName');
          }
        }

        // only match state and controllers if we have joining players
      } else if (joiningPlayers.length) {
        // GetAll prints its output with no category
        const text = uncategorizedText(line, info);
        if (text === null) return;
        const stateMatch = text.match(stateRegExp);
        const controllerMatch = text.match(controllerRegExp);

        // this line matches our PlayerName -> PlayerState pattern
        if (stateMatch?.groups) {
          const { name, state } = stateMatch.groups;

          // find the joining player that has a matching name
          const player = joiningPlayers.find(p => p.name === name);

          // check if another player is already using this state or if there's any joining player with this name
          if (!player || omegga.players.some(p => p.state === state)) return;

          // this player owns this state, find the controller now
          player.state = state;
          omegga.writeln(`GetAll BRPlayerState Owner Name=${state}`);

          // this line matches our PlayerState -> PlayerController pattern
        } else if (controllerMatch?.groups) {
          const { controller, state } = controllerMatch.groups;

          // find the joining player that has a matching state
          const player = joiningPlayers.find(p => p.state === state);

          // no player found
          if (!player) return;

          // assign the controller and state, remove the player from the joining players
          player.controller = controller;
          player.state = state;
          joiningPlayers.splice(joiningPlayers.indexOf(player), 1);

          // return the newly joined player
          return new Player(
            omegga,
            player.name,
            player.displayName,
            player.id,
            controller,
            state,
          );
        }
      }
    },
    // when there's a match, emit a join event and add the player to the player list
    callback(player) {
      omegga.emit('join', player);
      omegga.players.push(player);
      omegga.emit(
        'plugin:players:raw',
        omegga.players.map(p => p.raw()),
      );
    },
  };
};

export default join;
