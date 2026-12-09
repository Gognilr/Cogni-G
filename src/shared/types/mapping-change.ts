/** R59 IPC contract: clients never choose actor, mode, affected tasks, or authority. */
export type MappingEntry='STUDIO'|'EXCEPTION'|'RECEIPT';
export type MappingMode='single_user'|'controlled';
export type MappingDecision='APPROVE'|'REJECT'|'WITHDRAW';
export interface MappingActions {propose:boolean;approve:boolean;reject:boolean;withdraw:boolean}
export interface MappingPreview {approval_resource_ids:string[];preview_hash:string;mode:MappingMode;base_revision:number;changed_tags:string[];
  scanned_receipts:number;affected_receipts:number;unavailable_receipts:number;affected_tasks:number;
  visible_tasks:Array<{task_id:number;task_name:string}>;changes:Array<{raw_tag:string;before:string|null;after:string|null}>;actions:MappingActions}
export interface MappingProposal {proposal_id:string;entry:MappingEntry;status:'PENDING'|'APPROVED'|'REJECTED'|'WITHDRAWN';
  approval_resource_ids:string[];preview_hash:string;reason:string;proposer_name:string;created_at:string;decision_reason:string|null;
  mapping_revision:number|null;rebind_job_id:string|null;actions:MappingActions;stale?:boolean}
