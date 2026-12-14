// Types for the vendored gst2.0 GSTIN validator.
export function normalizeGstin(value: string): string
export function validateGstin(value: string): { valid: boolean; gstin: string; stateCode: string | null; stateName?: string | null; pan?: string | null; errors: { code: string; message: string }[] }
export function isValidGstin(value: string): boolean
