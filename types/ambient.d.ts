declare module 'node:sqlite' {
  export interface StatementSync {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  }

  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }

  export function backup(sourceDb: DatabaseSync, destination: string): Promise<number>;
}

declare module 'electron' {
  export const app: {
    isPackaged: boolean;
    whenReady(): Promise<void>;
    requestSingleInstanceLock(): boolean;
    getPath(name: 'userData' | 'logs' | 'appData' | 'temp'): string;
    getAppPath(): string;
    getLoginItemSettings(): { openAtLogin: boolean };
    setLoginItemSettings(settings: { openAtLogin: boolean; path?: string }): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
    quit(): void;
    exit(exitCode?: number): void;
  };
  export class BrowserWindow {
    constructor(options: Record<string, unknown>);
    loadURL(url: string): Promise<void>;
    isMinimized(): boolean;
    restore(): void;
    focus(): void;
    isDestroyed(): boolean;
    webContents: {
      setWindowOpenHandler(handler: () => { action: 'deny' | 'allow' }): void;
      on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): void;
    };
    static getAllWindows(): BrowserWindow[];
  }
  export const ipcMain: {
    handle(channel: string, listener: (_event: unknown, ...args: unknown[]) => unknown): void;
  };
  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: Record<string, unknown>): void;
  };
  export const ipcRenderer: {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  };
}
