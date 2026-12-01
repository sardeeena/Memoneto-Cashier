import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopRuntimeInfo {
  platform: string;
  isElectron: boolean;
  localServerUrl: string;
  uiUrl: string;
  dbPath: string;
  backupDir: string;
  logFilePath: string;
  openAtLogin: boolean;
  services: Array<{ name: string; running: boolean; restarts: number; healthUrl: string }>;
}

contextBridge.exposeInMainWorld('momentoDesktop', {
  getRuntime: (): Promise<DesktopRuntimeInfo> =>
    ipcRenderer.invoke('momento:get-runtime') as Promise<DesktopRuntimeInfo>,
  setAutoStart: (enabled: boolean): Promise<{ openAtLogin: boolean }> =>
    ipcRenderer.invoke('momento:set-autostart', enabled) as Promise<{ openAtLogin: boolean }>,
  restartServices: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('momento:restart-services') as Promise<{ ok: boolean }>,
});
