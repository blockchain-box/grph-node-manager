import { decodeBase64, encodeBase64, getAddress, Interface, parseEther, ZeroAddress } from "ethers";

export const stakingAddress = "0x0000000000000000000000000000000000000901";
const validatorRegistration = "registerValidator(bytes,uint256)";
const legacyRegistration = "registerValidator(address,string,string,string,string,uint256)";
const contract = new Interface([
  "function " + validatorRegistration,
  "function " + legacyRegistration,
  "function registerSentry(address,string,string,uint256,string,string,string,uint256)",
  "function applyToSentry(address)",
  "function approveApplication(uint256)",
  "function rejectApplication(uint256)",
  "function cancelApplication(uint256)",
]);

export interface AlchemyWallet {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

export type EnrollmentAction =
  | { type: "registerValidator"; consensusPublicKey: string; stake: string }
  | { type: "registerValidator"; agentAddress: string; nodeId: string; consensusPublicKey: string;
      encryptionPublicKey: string; moniker: string; stake: string }
  | { type: "registerSentry"; sentryId: string; name: string; country: string;
      capacity: number; encryptionPublicKey: string; nodeId: string; host: string; port: number }
  | { type: "applyToSentry"; sentryId: string }
  | { type: "approveApplication" | "rejectApplication" | "cancelApplication"; applicationId: string };

function address(value: string) {
  const result = getAddress(value);
  if (result === ZeroAddress) throw new Error("Provide a nonzero address.");
  return result;
}

function required(value: string) {
  if (!value?.trim()) throw new Error("Complete all enrollment fields.");
  return value.trim();
}

function nodeId(value: string) {
  if (!/^[0-9a-f]{40}$/i.test(value)) throw new Error("Enter the 40-character Comet node ID.");
  return value;
}

function argumentsFor(action: EnrollmentAction): unknown[] {
  switch (action.type) {
    case "registerValidator": {
      const key = required(action.consensusPublicKey);
      if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(key) || ![43, 2603].includes(key.replace(/=+$/, "").length)
          || key.endsWith("==")) throw new Error("Provide a base64 ML-DSA-65 or Ed25519 public key.");
      if (!/^\d+(\.\d{1,18})?$/.test(action.stake) || parseEther(action.stake) < parseEther("1"))
        throw new Error("Stake at least 1 GRPH with up to 18 decimals.");
      const bytes = decodeBase64(key.padEnd(Math.ceil(key.length / 4) * 4, "="));
      if (encodeBase64(bytes).replace(/=+$/, "") !== key.replace(/=+$/, ""))
        throw new Error("Invalid consensus public key encoding.");
      if (!("agentAddress" in action)) {
        if ("moniker" in action || "encryptionPublicKey" in action)
          throw new Error("Incomplete legacy validator metadata.");
        return [bytes, parseEther(action.stake)];
      }
      return [address(action.agentAddress), nodeId(action.nodeId), key, required(action.encryptionPublicKey),
        required(action.moniker), parseEther(action.stake)];
    }
    case "registerSentry":
      if (!Number.isInteger(action.capacity) || action.capacity < 1 || action.capacity > 999)
        throw new Error("Sentry capacity must be between 1 and 999.");
      if (!Number.isInteger(action.port) || action.port < 1 || action.port > 65535)
        throw new Error("Enter a valid P2P port.");
      return [address(action.sentryId), required(action.name), required(action.country), action.capacity,
        required(action.encryptionPublicKey), nodeId(action.nodeId), required(action.host), action.port];
    case "applyToSentry": return [address(action.sentryId)];
    case "approveApplication":
    case "rejectApplication":
    case "cancelApplication":
      if (!/^[1-9]\d{0,19}$/.test(action.applicationId) || BigInt(action.applicationId) >= 2n ** 64n)
        throw new Error("Enter a positive application ID within uint64 range.");
      return [BigInt(action.applicationId)];
    default: throw new Error("Unsupported staking action.");
  }
}

export function buildEnrollment(chainId: number, operator: string, action: EnrollmentAction) {
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error("Invalid EVM chain ID.");
  // GRPH debits the bond from the caller directly. All enrollment calls are nonpayable.
  const selector = action.type === "registerValidator"
    ? ("agentAddress" in action ? legacyRegistration : validatorRegistration)
    : action.type;
  return { from: address(operator), to: stakingAddress, chainId: "0x" + chainId.toString(16),
    value: "0x0", data: contract.encodeFunctionData(selector, argumentsFor(action)) };
}

export async function connectWallet(wallet: AlchemyWallet, chainId: number): Promise<string> {
  const accounts = await wallet.request({ method: "eth_requestAccounts" });
  if (!Array.isArray(accounts) || !accounts[0]) throw new Error("Connect an account in Alchemy Wallet.");
  const network = await wallet.request({ method: "alchemy_getActiveNetwork" }) as { chainId?: number } | null;
  const sessionChain = await wallet.request({ method: "eth_chainId" });
  if (network?.chainId !== chainId || Number(sessionChain) !== chainId)
    throw new Error("Select chain " + chainId + " in Alchemy Wallet and reconnect.");
  return address(accounts[0]);
}

export async function sendEnrollment(wallet: AlchemyWallet, chainId: number, operator: string, action: EnrollmentAction) {
  const transaction = buildEnrollment(chainId, operator, action);
  if (await connectWallet(wallet, chainId) !== transaction.from)
    throw new Error("Select the operator account in Alchemy Wallet.");
  const hash = await wallet.request({ method: "eth_sendTransaction", params: [transaction] });
  if (typeof hash !== "string" || !/^0x[0-9a-f]{64}$/i.test(hash))
    throw new Error("Check Alchemy Wallet activity before retrying. No valid transaction hash returned.");
  return hash;
}
