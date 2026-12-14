export type Host = {
  connection?: string;
  server?: string;
  manual?: boolean;
  host: string;
  port: number;
  user: string;
  identityFile?: string;
  knownHosts?: string;
};

export type Services = {
  evm: boolean;
  grpc: boolean;
  rest: boolean;
  indexer: boolean;
  gateway: boolean;
  solana: boolean;
};

export type Reading = {
  name: string;
  id: string;
  ports: Record<string, number>;
  height?: number;
  observedHeight?: number;
  remote?: Host;
  votingPower?: string;
  validatorAddress?: string;
  syncing?: boolean;
  peers?: number;
  peerCount?: number;
  latestBlockTime?: string;
  running?: boolean;
  services?: Services;
  indexing?: string;
  solanaAdapter?: { running: boolean; url?: string };
  explorer?: {
    enabled: boolean;
    running: boolean;
    url?: string;
    height?: number;
    error?: string;
  };
  resources?: {
    loopback?: boolean;
    ports?: number[];
    indexDisk?: number;
    rss?: number;
    cpu?: number;
    elapsed?: string;
    disk?: number;
    free?: number;
    total?: number;
    consolePort?: number;
  };
};

export type Member = Reading & {
  role: string;
  running: boolean;
  owned: boolean;
  recovery?: { address: string; pending: boolean };
  externalSigner?: boolean;
  controllable?: boolean;
};

export type Network = {
  participant?: boolean;
  enrollment?: { url: string; requiresCode: boolean };
  rehearsal?: boolean;
  bootstrap?: string[];
  revision?: string;
  serviceSelection?: boolean;
  restoredFrom?: string;
  remote?: Host;
  nodes?: Member[];
  label: string;
  chain: string;
  evm: number;
  min: number;
  max: number;
  base: Record<string, number>;
  external?: boolean;
  canStop?: boolean;
  configured?: boolean;
  digest?: string;
  version?: string;
  expires?: string;
  validators: (Reading & { address: string; socket?: string })[];
  running?: boolean;
};

export type NodeInfo = {
  name: string;
  role: string;
  externalSigner?: boolean;
  version: string;
  genesis: string;
  consistent: boolean;
  tls: boolean;
  managed: boolean;
  incomplete?: boolean;
  applied?: string;
  halt?: { name: string; height: number };
};
