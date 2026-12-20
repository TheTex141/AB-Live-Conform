'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('tx', {
  status: inv('engine:status'), locate: inv('engine:locate'), configureXp: inv('xp:configure'),
  pick: inv('files:pick'), expand: inv('files:expand'), probe: inv('files:probe'), frame: inv('files:frame'), black: inv('files:black'), key: inv('files:key'),
  plan: inv('job:plan'), start: inv('job:start'), cancel: inv('job:cancel'),
  folder: inv('dialog:folder'), reveal: inv('shell:reveal'), copy: inv('clip:copy'), openUrl: inv('shell:url'),
  load: inv('settings:get'), save: inv('settings:set'), watch: inv('watch:set'),
  version: inv('app:version'), checkUpdate: inv('upd:check'), installUpdate: inv('upd:install'), updateState: inv('upd:state'),
  busy: inv('app:busy'), pathFor: (f) => webUtils.getPathForFile(f),
  on: (ch, fn) => ipcRenderer.on(ch, (e, d) => fn(d))
});
