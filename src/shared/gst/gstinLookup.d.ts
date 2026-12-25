export type StatusKind = 'active' | 'cancelled' | 'suspended' | 'other'
export interface GstinDetails {
  gstin: string; legalName: string; tradeName: string; name: string; status: string; kind: StatusKind; active: boolean
  taxpayerType: string; registeredOn: string | null; cancelledOn: string | null; address: string; pincode: string; stateCode: string; blocked: boolean
}
export function statusKind(status: unknown): StatusKind
export function addressLine(address: unknown, pincode: unknown): string
export function parseLookup(json: unknown): GstinDetails | null
export const CACHE_DAYS: number
export function isFresh(fetchedAt: string | null | undefined, now?: number): boolean
