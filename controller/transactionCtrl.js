import Transaction from '../models/transactionModel.js'
import { stripe } from '../libs/stripe.js'

const isAdminUser = (user) => String(user?.role || '').trim() === 'Admin'

const isOwner = (transaction, user) =>
  Boolean(transaction?.user && user?._id) &&
  String(transaction.user) === String(user._id)

/**
 * Records a completed Stripe Checkout payment. The browser sends only the
 * session_id; status and amount are read from Stripe here, never trusted from
 * the request body.
 */
export const createRequest = async (req, res) => {
  try {
    const sessionId = String(req.body?.session_id || '').trim()
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      return res.status(400).json({ message: 'A valid session_id is required' })
    }

    const existing = await Transaction.findOne({ stripe_session_id: sessionId })
    if (existing) {
      if (isOwner(existing, req.user)) {
        // Same buyer reloading the success page: return the original record.
        return res.status(200).json({
          message: 'Transaction already recorded',
          transaction: existing,
        })
      }
      return res
        .status(409)
        .json({ message: 'This payment has already been recorded' })
    }

    let session
    let paymentIntent
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId)
      paymentIntent = session?.payment_intent
        ? await stripe.paymentIntents.retrieve(session.payment_intent)
        : null
    } catch {
      return res.status(400).json({ message: 'Payment session not found' })
    }

    if (session?.payment_status !== 'paid' || paymentIntent?.status !== 'succeeded') {
      return res.status(402).json({ message: 'Payment has not been completed' })
    }

    const newRequest = new Transaction({
      user: req.user._id,
      payment_provider: 'stripe',
      stripe_session_id: sessionId,
      payment_method_status: paymentIntent.status,
      total_amount: session.amount_total / 100,
      total_paid: session.amount_total / 100,
      payment_details: {
        payment_status: paymentIntent.status,
        amount_total: session.amount_total,
        currency: session.currency,
        session_id: sessionId,
        payment_intent_id: paymentIntent.id,
      },
    })

    await newRequest.save()

    res.status(201).json({
      message: 'Request submitted successfully',
      transaction: newRequest,
    })
  } catch (error) {
    res.status(500).json({ message: 'Error submitting request', error })
  }
}

export const getRequests = async (req, res) => {
  try {
    const filter = { isDeleted: false }
    if (!isAdminUser(req.user)) {
      filter.user = req.user._id
    }
    const requests = await Transaction.find(filter).select('-_id')
    res.status(200).json(requests)
  } catch (error) {
    res.status(500).json({ message: 'Error fetching requests', error })
  }
}

export const getRequestById = async (req, res) => {
  try {
    const transaction = await Transaction.findOne({
      uuid: req.params.id,
      isDeleted: false,
    }).lean()
    // Same 404 for "not found" and "not yours" so ids can't be probed.
    if (
      !transaction ||
      (!isAdminUser(req.user) && !isOwner(transaction, req.user))
    ) {
      return res.status(404).json({ message: 'Transaction not found' })
    }

    res.status(200).json(transaction)
  } catch (error) {
    console.error('Error fetching request: ', error) // Log the error for better debugging
    res.status(500).json({ message: 'Error fetching request', error })
  }
}

export const updateRequest = async (req, res) => {
  try {
    const { id } = req.params
    const updatedRequest = await Transaction.findOneAndUpdate(
      { uuid: id, isDeleted: false },
      req.body,
      {
        new: true,
      }
    )
    if (!updatedRequest) {
      return res.status(404).json({ message: 'Transaction not found' })
    }
    res.status(200).json({
      message: 'Transaction updated successfully',
      transaction: updatedRequest,
    })
  } catch (error) {
    res.status(500).json({ message: 'Error updating Transaction', error })
  }
}
