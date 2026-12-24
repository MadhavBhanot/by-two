import type { Evidence } from '../shared/api.ts'
import { at } from './run.ts'

/** Stands in for the lab's own release record. The desk can only name one of these, never write its own. */
export const FIXTURES = {
  'R-042-release': {
    reportId: 'R-042',
    edition: 1,
    orderRef: 'L-042',
    sampleRef: 'S-042',
    codes: ['LFT', 'TSH', 'VITD'],
    sourceRef: 'LAB-REL-042',
    reviewedAt: at('14:45'),
    releasedAt: at('14:45'),
  },
  /** The right report, but without the repeated test. */
  'R-042-incomplete': {
    reportId: 'R-042',
    edition: 1,
    orderRef: 'L-042',
    sampleRef: 'S-042',
    codes: ['LFT', 'VITD'],
    sourceRef: 'LAB-REL-042-PART',
    reviewedAt: at('14:45'),
    releasedAt: at('14:45'),
  },
  /** A genuine release of somebody else's report. */
  'R-043-release': {
    reportId: 'R-043',
    edition: 1,
    orderRef: 'L-043',
    sampleRef: 'S-043',
    codes: ['LFT', 'TSH'],
    sourceRef: 'LAB-REL-043',
    reviewedAt: null,
    releasedAt: at('14:45'),
  },
} satisfies Record<string, Evidence>
