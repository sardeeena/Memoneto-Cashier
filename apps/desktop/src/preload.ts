import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('momentoDesktop', {
  getRuntime: (): Promise<{ platform: string; isElectron: boolean; localServerUrl: string }> =>
    ipcRenderer.invoke('momento:get-runtime') as Promise<{
      platform: string;
      isElectron: boolean;
      localServerUrl: string;
    }>,
});
