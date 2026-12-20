import type { DesignVaultBridge } from '../../electron/preload';

declare global {
  interface Window {
    designVault?: DesignVaultBridge;
  }
}

export {};
