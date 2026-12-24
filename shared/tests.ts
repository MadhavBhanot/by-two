export const TEST_NAMES = {
  LFT: 'Liver function panel',
  VITD: 'Vitamin D (25-OH)',
  TSH: 'Thyroid-stimulating hormone',
} as const

export type TestCode = keyof typeof TEST_NAMES
