export const catalogSections = {
  countries: "Countries",
  universities: "Universities",
  fee_structures: "Fee structures",
  fee_structure_items: "Fee items",
  workflow_templates: "Workflows",
  workflow_stage_templates: "Stages",
  workflow_step_templates: "Steps",
  document_templates: "Document templates",
} as const;
export type CatalogTable = keyof typeof catalogSections;
export type CatalogRecord = {
  id: string; name: string; updated_at: string; code?: string; version?: number;
  is_active?: boolean; currency?: string; amount?: number;
};
