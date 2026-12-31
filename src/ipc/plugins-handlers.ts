import type { Session } from '../core/session.js';
import { droppedFile } from '../plugins/files.js';
import { needPlugins } from '../plugins/registry.js';
import type { Args, Method } from './api.js';

/** What each `plugins.*` method does (see plugins-api.ts). */

type PluginsMethod = Extract<Method, `plugins.${string}`>;
type PluginsHandlers = { readonly [M in PluginsMethod]: (s: Session, ...args: Args<M>) => unknown };

export const PLUGINS_HANDLERS = {
  'plugins.add': (s, from) => needPlugins(s).add(from),
  'plugins.create': (s, parent, name) => needPlugins(s).create(parent ?? undefined, name),
  'plugins.copy': (s, id) => needPlugins(s).copy(id),
  'plugins.keepChat': (s, id, chat) => needPlugins(s).keepChat(id, chat),
  'plugins.allow': (s, id, abilities) => needPlugins(s).allow(id, abilities),
  'plugins.turnOff': (s, id) => needPlugins(s).turnOff(id),
  'plugins.reload': (s, id) => needPlugins(s).reload(id),
  'plugins.remove': (s, id, withData) => needPlugins(s).remove(id, withData),
  'plugins.kept': (s, id) => needPlugins(s).kept(id),
  'plugins.clear': (s, id) => needPlugins(s).clear(id),
  'plugins.pause': (s, on) => needPlugins(s).pause(on),
  'plugins.styles': (s, id) => needPlugins(s).styles(id),
  'plugins.startProgram': (s, id, program, project) => needPlugins(s).startProgram(id, program, project),
  'plugins.stopProgram': (s, id, program, project) => needPlugins(s).stopProgram(id, program, project),
  'plugins.say': (s, id, to, text) => needPlugins(s).say(id, to, text),
  'plugins.missing': (s, id, screen, project) => needPlugins(s).missing(id, screen, project),
  'plugins.stored': (s, id) => needPlugins(s).stored(id),
  'plugins.store': (s, id, key, value) => needPlugins(s).store(id, key, value),
  'plugins.dropped': (_s, file) => droppedFile(file),
  'plugins.note': (s, id, from, text) => needPlugins(s).note(id, from, text),
  'plugins.modFailed': (s, id, why) => needPlugins(s).modFailed(id, why),
  'plugins.report': (s, id) => needPlugins(s).report(id),
} satisfies PluginsHandlers;
