import { TaskType, CallStatus } from '../enums';

export interface PromptTemplate {
  id: number;
  template_code: string;
  template_name: string;
  task_type: TaskType;
  model_type: string | null;
  is_default: boolean;
  active_version_no: string;
  enabled: boolean;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface PromptTemplateVersion {
  id: number;
  template_code: string;
  version_no: string;
  role_prompt: string;
  task_prompt: string;
  data_prompt: string;
  reasoning_prompt: string;
  output_prompt: string;
  extra_prompt: string | null;
  version_note: string | null;
  created_by: string;
  created_at: string;
  is_system_seed: boolean;
  source_version_no: string | null;
  render_preview_example: string | null;
  updated_at: string | null;
}

export interface PromptTemplateUsage {
  id: number;
  task_id: number;
  request_id: string;
  template_code: string;
  template_version_no: string;
  model_type: string | null;
  schema_version: string;
  rendered_prompt_hash: string;
  request_payload_summary: string | null;
  response_payload_summary: string | null;
  call_status: CallStatus;
  called_at: string;
}

export interface RenderedPromptMetadata {
  template_code: string;
  template_version_no: string;
  task_type: TaskType;
  model_type: string | null;
  rendered_at: string;
}