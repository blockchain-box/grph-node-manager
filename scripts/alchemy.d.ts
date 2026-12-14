import type { AlchemyWallet } from "./enrollment.js";
export * from "./enrollment.js";
export declare function createWallet(options: {
  appName: string;
  walletUrl?: string;
  relayUrl?: string;
}): AlchemyWallet & { disconnect(): void };
