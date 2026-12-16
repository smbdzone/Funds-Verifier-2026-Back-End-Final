import { stripe } from '../libs/stripe.js'
import Transaction from '../models/transactionModel.js'
import ConsumedPayment from '../models/consumedPaymentModel.js'

/**
 * Server-side checks for the listing evaluation fee.
 *
 * Previously the listing create/update trusted the browser for:
 *  - payment_provider: 'clozer' / clozer_transaction_id (skipped the fee),
 *  - customerId / paymentMethod (card used for the deferred fee charge),
 *  - evaluationFeePaidAmount / EvaluationPaymentStatus.
 * These helpers verify the payment with Stripe / our Clozer records and make
 * evaluationFeePaidAmount a server-owned value.
 */

const PAID_CLOZER_STATUSES = new Set([
  'approved',
  'active',
  'completed',
  'paid',
  'succeeded',
])

const SERVER_OWNED_FEE_FIELDS = ['evaluationFeePaidAmount', 'EvaluationPaymentStatus']

const isAdmin = (user) => String(user?.role || '').trim() === 'Admin'

const fail = (status, message) => ({ ok: false, status, message })

const verifyClozer = async (body, user) => {
  const fvTransactionId = String(body.clozer_transaction_id || '').trim()
  if (!fvTransactionId) {
    return fail(402, 'Installment payment reference is missing. Please pay again.')
  }

  const tx = await Transaction.findOne({
    fvTransactionId,
    payment_provider: 'clozer',
    user: user._id,
    isDeleted: false,
  }).lean()

  if (!tx || tx.service_type !== 'evaluation') {
    return fail(402, 'Installment payment not found for this account.')
  }

  const clozerStatus = String(tx.clozer_status || '').toLowerCase()
  const paymentStatus = String(tx.payment_method_status || '').toLowerCase()
  if (
    !PAID_CLOZER_STATUSES.has(clozerStatus) &&
    !['active', 'succeeded'].includes(paymentStatus)
  ) {
    return fail(402, 'Installment payment has not been approved yet.')
  }

  // Use each Clozer evaluation payment for one listing only.
  const ref = `clozer:${fvTransactionId}`
  try {
    await ConsumedPayment.create({ ref, userId: user._id, purpose: 'evaluation' })
  } catch (err) {
    if (err?.code === 11000) {
      return fail(409, 'This installment payment has already been used for a listing.')
    }
    throw err
  }

  return {
    ok: true,
    mode: 'clozer',
    paidAmount: Number(tx.total_amount) || 0,
    release: () => ConsumedPayment.deleteOne({ ref }).catch(() => {}),
    markUsed: (listingId, assetType) =>
      ConsumedPayment.updateOne(
        { ref },
        { listingId: String(listingId || ''), assetType },
      ).catch(() => {}),
  }
}

const verifyStripeCard = async (body, user) => {
  const customerId = String(body.customerId || '').trim()
  const paymentMethod = String(body.paymentMethod || '').trim()
  if (!/^cus_[A-Za-z0-9]+$/.test(customerId) || !/^pm_[A-Za-z0-9]+$/.test(paymentMethod)) {
    return fail(402, 'Evaluation payment is required before submitting.')
  }

  let pm
  let customer
  try {
    pm = await stripe.paymentMethods.retrieve(paymentMethod)
    customer = await stripe.customers.retrieve(customerId)
  } catch {
    return fail(402, 'Evaluation payment could not be verified. Please pay again.')
  }

  const pmCustomer = typeof pm?.customer === 'string' ? pm.customer : pm?.customer?.id
  if (pmCustomer !== customerId || !customer || customer.deleted) {
    return fail(402, 'Evaluation payment could not be verified. Please pay again.')
  }

  // The Stripe customer must belong to this user (customers created before the
  // metadata was added are matched by email).
  const metaUserId = customer.metadata?.fvUserId
  const sameEmail =
    String(customer.email || '').trim().toLowerCase() ===
    String(user.email || '').trim().toLowerCase()
  if (metaUserId ? metaUserId !== String(user._id) : !sameEmail) {
    return fail(403, 'This payment card does not belong to your account.')
  }

  return {
    ok: true,
    mode: 'stripe',
    // Card on file for the deferred evaluation charge: record the fee as
    // committed at the listing's evaluation price.
    paidAmount: Number(body.evaluationFeePrice) || 0,
    customerId,
    paymentMethod,
    release: async () => {},
    markUsed: async () => {},
  }
}

/**
 * Call before creating a listing. Mutates body: removes browser-supplied fee
 * fields, sets verified customerId/paymentMethod and evaluationFeePaidAmount.
 * Returns { ok, status, message } on failure; on success { ok, mode, release,
 * markUsed } where release() must be called if the listing is not created.
 */
export const verifyEvaluationPaymentForCreate = async ({ body, user, isOffPlan = false }) => {
  for (const f of SERVER_OWNED_FEE_FIELDS) delete body[f]

  const noop = { ok: true, mode: 'none', release: async () => {}, markUsed: async () => {} }
  if (isOffPlan) return noop

  const wantsClozer =
    body.payment_provider === 'clozer' || Boolean(body.clozer_transaction_id)
  const hasCard = Boolean(body.customerId || body.paymentMethod)

  // Admins may create listings without an evaluation payment.
  if (isAdmin(user) && !wantsClozer && !hasCard) return noop

  const result = wantsClozer
    ? await verifyClozer(body, user)
    : await verifyStripeCard(body, user)
  if (!result.ok) return result

  if (result.mode === 'stripe') {
    body.customerId = result.customerId
    body.paymentMethod = result.paymentMethod
    delete body.payment_provider
    delete body.clozer_transaction_id
  }
  if (result.paidAmount > 0) body.evaluationFeePaidAmount = result.paidAmount
  return result
}

/**
 * Call on listing update. Only admins may change the recorded evaluation fee
 * payment; for everyone else those fields are dropped.
 */
export const protectEvaluationFeeFieldsOnUpdate = (body, user) => {
  if (!body || typeof body !== 'object' || isAdmin(user)) return body
  for (const f of SERVER_OWNED_FEE_FIELDS) delete body[f]
  return body
}
