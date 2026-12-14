import { createAlchemyProvider, localWalletRelayUrl } from "./connector.js";
export * from "../src/enrollment.ts";

export function createWallet(options) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  return createAlchemyProvider({
    ...options,
    walletUrl: options.walletUrl ?? (local ? "http://localhost:5173" : undefined),
    relayUrl: options.relayUrl ?? (local ? localWalletRelayUrl() : undefined),
  });
}
