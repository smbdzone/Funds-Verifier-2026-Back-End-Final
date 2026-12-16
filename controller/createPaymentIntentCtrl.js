import { stripe } from '../libs/stripe.js'
import Price from '../models/priceModel.js'

/**
 * Creates a Stripe PaymentIntent for the evaluation payment modal.
 *
 * Requires a logged-in user (authMiddleware). The Stripe customer is always the
 * logged-in user's own email; the browser cannot pick the customer.
 *
 * The amount is not free-form. Two purposes are supported:
 *  - 'card-setup'        fixed 2 AED charge that saves the card for the
 *                        off-session evaluation fee (see utils/workers).
 *  - 'evaluation-top-up' extra fee when a listing's evaluation is re-priced.
 *                        Must be a whole number of fils, at least 2 AED and
 *                        no more than the highest evaluation fee configured
 *                        in the price catalog.
 *
 * The PaymentIntent carries fvUserId / fvUserUuid / purpose metadata so the
 * payment can be verified server-side later.
 */

const CARD_SETUP_AMOUNT_FILS = 200 // 2 AED
const MIN_TOP_UP_FILS = 200 // 2 AED
// Default evaluation fee (matches the off-session worker) used as the floor of
// the top-up ceiling when the price catalog is empty or lower.
const DEFAULT_MAX_EVALUATION_FEE_AED = 2500

const PURPOSES = new Set(['card-setup', 'evaluation-top-up'])

const parseAed = (value) => {
  const n = Number(String(value ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) ? n : 0
}

const getMaxEvaluationFeeFils = async () => {
  const rows = await Price.find({ isDeleted: false }).select('price').lean()
  const maxAed = rows.reduce(
    (max, row) => Math.max(max, parseAed(row.price)),
    DEFAULT_MAX_EVALUATION_FEE_AED,
  )
  return Math.round(maxAed * 100)
}

export const createPaymentIntent = async (req, res) => {
  try {
    if (!process.env.STRIPE_SECRET_KEY?.trim()) {
      console.error(
        '[create-payment-intent] STRIPE_SECRET_KEY is missing or empty',
      )
      return res.status(500).json({
        error:
          'Payments are not configured on this server (missing STRIPE_SECRET_KEY).',
      })
    }

    const user = req.user
    const email = String(user?.email || '').trim()
    if (!email) {
      return res.status(400).json({
        error:
          'Your profile email is required to process payment. Please update your account.',
      })
    }

    const rawAmount = Number(req.body?.amount)
    // Older frontends send only { amount }: 200 fils = card setup, else top-up.
    let purpose = String(req.body?.purpose || '').trim()
    if (!purpose) {
      purpose =
        rawAmount === CARD_SETUP_AMOUNT_FILS ? 'card-setup' : 'evaluation-top-up'
    }
    if (!PURPOSES.has(purpose)) {
      return res.status(400).json({ error: 'Unknown payment purpose' })
    }

    let amount
    if (purpose === 'card-setup') {
      amount = CARD_SETUP_AMOUNT_FILS
    } else {
      const maxFils = await getMaxEvaluationFeeFils()
      if (
        !Number.isInteger(rawAmount) ||
        rawAmount < MIN_TOP_UP_FILS ||
        rawAmount > maxFils
      ) {
        console.warn('[create-payment-intent] rejected top-up amount', {
          userId: String(user._id),
          amount: req.body?.amount,
          maxFils,
        })
        return res.status(400).json({ error: 'Invalid payment amount' })
      }
      amount = rawAmount
    }

    const existingCustomers = await stripe.customers.list({ email, limit: 1 })
    let customer
    if (existingCustomers?.data?.length > 0) {
      customer = existingCustomers.data[0].id
    } else {
      const newCustomer = await stripe.customers.create({
        email,
        metadata: { fvUserId: String(user._id), fvUserUuid: user.uuid || '' },
      })
      customer = newCustomer.id
    }

    const paymentIntent = await stripe.paymentIntents.create({
      amount,
      currency: 'aed',
      customer,
      setup_future_usage: 'off_session',
      automatic_payment_methods: { enabled: true },
      metadata: {
        fvUserId: String(user._id),
        fvUserUuid: user.uuid || '',
        purpose,
      },
    })

    return res.status(200).json({
      clientSecret: paymentIntent.client_secret,
      customerId: customer,
      paymentMethodId: paymentIntent.payment_method,
    })
  } catch (error) {
    console.error('Stripe error:', error)
    return res.status(500).json({ error: 'Could not start payment' })
  }
}
