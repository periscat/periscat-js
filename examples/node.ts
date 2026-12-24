// #region handler
import { createPeriscat } from '@periscat/node'

const periscat = createPeriscat({ key: process.env.PERISCAT_SECRET_KEY })

export async function handler(event: { userId: string; accountId: string }) {
  periscat.track({
    name: 'report_generated',
    userId: event.userId,
    accountId: event.accountId,
    props: { format: 'pdf', pages: 12 },
  })

  const sent = await periscat.flush() // { accepted, rejected, failed }, never throws
  if (sent.failed) console.warn(`${sent.failed} analytics events were lost`)

  return { statusCode: 200 }
}
// #endregion

declare const invoice: { id: string; paidAt: string; userId: string }

// #region retry
// a retry of the same invoice sends the same id and ts, so it is not counted twice
periscat.track({
  name: 'invoice_paid',
  id: `invoice_paid_${invoice.id}`,
  ts: new Date(invoice.paidAt),
  userId: invoice.userId,
  actor: 'system',
})
// #endregion
