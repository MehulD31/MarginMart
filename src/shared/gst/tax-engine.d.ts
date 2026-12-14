// Types for the vendored gst2.0 tax engine (only what src/features/admin/gstBill.ts uses).
export interface LineInput {
  description?: string; hsn?: string; uqc?: string; quantity?: string | number; unitPrice: string | number
  discount?: string | number; discountType?: 'amount' | 'percent'; rate: string | number; cessRate?: string | number; taxIncluded?: boolean
}
export interface Issue { code: string; message: string }
export interface Line {
  description: string; hsn: string | null; uqc: string; quantity: number; unitPrice: number; rate: number
  grossAmountPaise: bigint; discountPaise: bigint; taxableValuePaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint
  cessPaise: bigint; totalTaxPaise: bigint; totalPaise: bigint; taxableValue: number; cgst: number; sgst: number; igst: number; total: number
  warnings: Issue[]
}
export interface Invoice {
  invoiceNumber: string | null; invoiceDate: string | null; invoiceType: string; classification: 'intra' | 'inter'
  placeOfSupply: { code: string; name: string; warnings: string[] }
  recipientGstin: string | null; lines: Line[]
  totals: {
    taxableValuePaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint; cessPaise: bigint; totalTaxPaise: bigint
    roundOffPaise: bigint; grandTotalPaise: bigint
  }
  errors: Issue[]; warnings: Issue[]; valid: boolean
}
export class GstValidationError extends Error { code: string; details: Issue[] }
export function computeInvoice(input: {
  invoiceNumber?: string; invoiceDate?: string; invoiceType?: 'B2B' | 'B2C'; supplierGstin?: string; supplierState?: string | number
  recipientGstin?: string; recipientName?: string; recipientState?: string | number; recipientRegistered?: boolean
  placeOfSupply?: string | number; roundOff?: boolean; lines: LineInput[]
}): Invoice
