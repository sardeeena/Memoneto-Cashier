import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface PrinterConnectionStatus {
  mode: 'simulator' | 'windows_usb';
  target: string;
  connected: boolean;
  hardwareVerified: boolean;
  details: string;
}

export interface PrintExecutionResult {
  success: boolean;
  adapterUsed: string;
  hardwareVerified: boolean;
  errorMessage?: string;
}

export interface PrinterAdapter {
  readonly name: string;
  readonly hardwareVerified: boolean;
  detectConnection(): Promise<PrinterConnectionStatus>;
  sendRaw(escposBuffer: Buffer): Promise<PrintExecutionResult>;
}

export class SimulatorPrinterAdapter implements PrinterAdapter {
  readonly name = 'simulator';
  readonly hardwareVerified = false;
  private simulateFailure: boolean;
  private target: string;

  constructor(target = 'SIM-80MM', simulateFailure = false) {
    this.target = target;
    this.simulateFailure = simulateFailure;
  }

  async detectConnection(): Promise<PrinterConnectionStatus> {
    return {
      mode: 'simulator',
      target: this.target,
      connected: !this.simulateFailure,
      hardwareVerified: false,
      details: this.simulateFailure
        ? 'Simulated printer offline (failure injection active)'
        : 'Simulated ESC/POS printer ready (not physical hardware)',
    };
  }

  async sendRaw(_escposBuffer: Buffer): Promise<PrintExecutionResult> {
    if (this.simulateFailure) {
      return {
        success: false,
        adapterUsed: this.name,
        hardwareVerified: false,
        errorMessage: 'Simulated thermal printer disconnected or out of paper',
      };
    }
    return {
      success: true,
      adapterUsed: this.name,
      hardwareVerified: false,
    };
  }
}

/**
 * Windows USB / Raw Printer Share ESC/POS Adapter.
 * Requires actual Windows hardware validation on the target cashier PC before claiming compatibility.
 */
export class WindowsUsbEscPosAdapter implements PrinterAdapter {
  readonly name = 'windows_usb';
  readonly hardwareVerified = false;
  private target: string;

  constructor(target: string) {
    this.target = target;
  }

  async detectConnection(): Promise<PrinterConnectionStatus> {
    if (process.platform !== 'win32') {
      return {
        mode: 'windows_usb',
        target: this.target,
        connected: false,
        hardwareVerified: false,
        details: `Windows USB printer "${this.target}" unavailable on host OS (${process.platform}). Pending Windows hardware validation.`,
      };
    }

    try {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Get-Printer -Name '${this.target.replace(/'/g, "''")}' | Select-Object -ExpandProperty PrinterStatus`,
      ]);
      const status = stdout.trim();
      return {
        mode: 'windows_usb',
        target: this.target,
        connected: status.length > 0,
        hardwareVerified: false,
        details: `Windows Spooler status: ${status || 'Unknown'} (pending physical receipt test)`,
      };
    } catch (err) {
      return {
        mode: 'windows_usb',
        target: this.target,
        connected: false,
        hardwareVerified: false,
        details: err instanceof Error ? err.message : 'Unable to query Windows printer spooler',
      };
    }
  }

  async sendRaw(escposBuffer: Buffer): Promise<PrintExecutionResult> {
    if (process.platform !== 'win32') {
      return {
        success: false,
        adapterUsed: this.name,
        hardwareVerified: false,
        errorMessage: `Windows USB printing requires win32 host (current: ${process.platform}). Sale remains saved; print manually or use simulator.`,
      };
    }

    if (!this.target || this.target.trim().length === 0) {
      return {
        success: false,
        adapterUsed: this.name,
        hardwareVerified: false,
        errorMessage: 'No Windows printer target configured',
      };
    }

    // Support UNC share path (e.g. \\localhost\POS80) or raw spooler file copy
    const tmpFile = `${process.env.TEMP || 'C:\\Windows\\Temp'}\\momento-print-${Date.now()}.bin`;
    try {
      fs.writeFileSync(tmpFile, escposBuffer);
      if (this.target.startsWith('\\\\')) {
        fs.copyFileSync(tmpFile, this.target);
      } else {
        await execFileAsync('cmd.exe', ['/c', 'copy', '/b', tmpFile, `\\\\localhost\\${this.target}`]);
      }
      return {
        success: true,
        adapterUsed: this.name,
        hardwareVerified: false,
      };
    } catch (err) {
      return {
        success: false,
        adapterUsed: this.name,
        hardwareVerified: false,
        errorMessage: err instanceof Error ? err.message : 'Windows raw print transfer failed',
      };
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export function createPrinterAdapter(
  mode: 'simulator' | 'windows_usb',
  target: string,
  simulateFailure = false
): PrinterAdapter {
  if (mode === 'windows_usb') {
    return new WindowsUsbEscPosAdapter(target);
  }
  return new SimulatorPrinterAdapter(target, simulateFailure);
}
