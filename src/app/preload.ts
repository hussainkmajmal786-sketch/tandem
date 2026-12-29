import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from './api';
const api: Api = {
  state: () => ipcRenderer.invoke('state'),
  save: (s, key) => ipcRenderer.invoke('save', s, key),
  start: (task, spoken) => ipcRenderer.invoke('start', task, spoken),
  connectClaude: () => ipcRenderer.invoke('connect-claude'),
  getVoice: () => ipcRenderer.invoke('get-voice'),
  transcribe: (audio) => ipcRenderer.invoke('transcribe', audio),
  warmVoice: () => ipcRenderer.send('warm-voice'),
  pause: () => ipcRenderer.send('pause'),
  change: (text, heard) => ipcRenderer.invoke('change', text, heard),
  stop: () => ipcRenderer.send('stop'),
  approve: (a) => ipcRenderer.send('approve', a),
  answer: (t) => ipcRenderer.send('answer', t),
  hide: () => ipcRenderer.send('hide'),
  resize: (h) => ipcRenderer.send('resize', h),
  on: (f) => { ipcRenderer.on('ui', (_e, m) => f(m)); },
};
contextBridge.exposeInMainWorld('tandem', api);
