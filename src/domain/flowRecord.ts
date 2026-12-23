/**
 * Shared work, lifecycle, risk, milestone, governance and audit record.
 *
 * Kept in the domain layer so persistence contracts do not depend on Dexie.
 */
export interface FlowRecord {
  id: string
  projectId: string
  title: string
  type: string
  status: string
  owner: string
  dueDate: string
  priority: string
  description: string
  createdAt: string
  updatedAt: string
  [key: string]: unknown
}
