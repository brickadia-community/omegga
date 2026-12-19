import { type MatchGenerator } from './types';

const chat: MatchGenerator<{
  type: string;
  name: string;
  id?: string;
  kicker?: string;
  reason?: string;
  message?: string;
  duration?: string;
}> = omegga => {
  // pattern to get PlayerController from a leave message
  const chatRegExp =
    /^\[SenderId: (?<userId>[^\]]+)\] (?<name>.+?): (?<message>.+)$/;
  const kickRegExp =
    /^(?<name>.+?) was kicked by (?<kicker>.+?) \((?<reason>.+?)\)$/;
  // `Someone was banned by Admin (griefing), expires in 1 minute`. The expiry
  // clause is optional because only the timed form has been observed, and a
  // permanent ban has no expiry to report.
  const banRegExp =
    /^(?<name>.+?) was banned by (?<kicker>.+?) \((?<reason>.+?)\)(?:, expires in (?<duration>.+))?$/;

  const exists = (name: string, id?: string) =>
    id
      ? omegga.players.some(p => p.id === id)
      : omegga.players.some(p => p.displayName === name);

  const sanitizeMsg = (msg: string) =>
    msg
      .toString()
      .replace(/&gt;/g, '>')
      .replace(/&und;/g, '_')
      .replace(/&lt;/g, '<')
      .replace(/&scl;/g, ';');

  const sanitizeName = (name: string) =>
    name.toString().replace(/&und;/g, '_').replace(/&scl;/g, ';');

  // a display name can hold `: `, so with the sender known the name is read
  // up to the sender's own display name rather than to the first `: `
  const splitSender = (id: string, name: string, message: string) => {
    const displayName = omegga.players.find(p => p.id === id)?.displayName;
    const text = `${name}: ${message}`;
    for (let i = text.indexOf(': '); i !== -1; i = text.indexOf(': ', i + 1))
      if (sanitizeName(text.slice(0, i)) === displayName)
        return { name: text.slice(0, i), message: text.slice(i + 2) };
    return { name, message };
  };

  return {
    // listen for chat messages
    pattern(_line, logMatch, info) {
      // line is not generic console log
      if (!logMatch?.groups) return;

      const { generator, data } = logMatch.groups;
      // check if log is a chat log
      if (generator !== 'LogChat') return;

      // a line a console request logged is a broadcast, which can say
      // anything, and never a player's own chat, kick or ban
      if (info?.execution) return;

      // match the chat log to the chat message pattern
      const chatMatch = data.match(chatRegExp);
      const kickMatch = data.match(kickRegExp);
      const banMatch = data.match(banRegExp);

      if (chatMatch?.groups) {
        const { userId: id } = chatMatch.groups;
        let { name, message } = splitSender(
          id,
          chatMatch.groups.name,
          chatMatch.groups.message,
        );

        name = sanitizeName(name);
        message = sanitizeMsg(message);

        // no player has this name. probably a bug
        if (!exists(name, id)) return;

        // return the player with the corresponding controller
        return { type: 'chat', id, name, message };
      } else if (kickMatch?.groups) {
        let { name, kicker, reason } = kickMatch.groups;
        name = sanitizeName(name);
        kicker = sanitizeName(kicker);
        reason = sanitizeMsg(reason);

        if (!exists(name) || !exists(kicker)) return;

        return { type: 'kick', name, kicker, reason };
      } else if (banMatch?.groups) {
        let { name, kicker, reason } = banMatch.groups;
        const { duration } = banMatch.groups;
        name = sanitizeName(name);
        kicker = sanitizeName(kicker);
        reason = sanitizeMsg(reason);

        // unlike a kick, a ban can name someone who is not connected, so the
        // banned player is deliberately not checked against the player list
        if (!exists(kicker)) return;

        return { type: 'ban', name, kicker, reason, duration };
      }
    },
    // when there's a match, emit the chat message event
    callback({ type, id, name, kicker, message, reason, duration }) {
      if (type === 'chat') {
        const player = omegga.players.find(p => p.id === id);
        // Use the player's non-display-name if available
        if (player) name = player.name;
        omegga.emit('chat', name, message);

        // chat command parsing, emit `chatcmd:test` when `!test` is sent in chat
        if (message?.startsWith('!')) {
          const [cmd, ...args] = message.slice(1).split(' ');
          if (cmd.length > 0) {
            omegga.emit('chatcmd:' + cmd.toLowerCase(), name, ...args);
            omegga.emit('chatcmd', cmd.toLowerCase(), name, ...args);
          }
        }
      } else if (type === 'kick') {
        omegga.emit('kick', name, kicker, reason);
      } else if (type === 'ban') {
        omegga.emit('ban', name, kicker, reason, duration);
      }
    },
  };
};

export default chat;
