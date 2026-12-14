import type { ReactElement, Ref, RefObject } from "react";
import type { NodeRequest, NodeResult } from "./manager.js";
export type PanelHandle = { open(mode: "Deploy" | "Manage" | "Enroll" | "Danger zone" | "Reset network", action?: string): void };
export declare function NodeDocs(props: {
  panelRef: RefObject<PanelHandle | null>;
  foundation?: boolean;
  topic?: string | null;
  onTopic?: (topic: string) => void;
}): ReactElement;
export declare function NodePanel(props: {
  panelRef?: Ref<PanelHandle>;
  execute: (request: NodeRequest | import("./cleanup.js").CleanupRequest) => Promise<NodeResult>;
  network?: string;
  foundation?: boolean;
  rehearsal?: () => Promise<{error:string} | {installed:true; role:string; version:string} | {installed?:false; manifestUrl:string; publicKey:string; version:string; platform:string}>;
}): ReactElement;
