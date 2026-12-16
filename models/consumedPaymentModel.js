import mongoose from 'mongoose'

/**
 * One row per payment that has been used to pay for something (e.g. a Clozer
 * evaluation transaction used to create a listing). The unique `ref` makes
 * "use this payment once" atomic, so the same payment can't pay for two
 * listings.
 */
const consumedPaymentSchema = new mongoose.Schema(
  {
    ref: { type: String, required: true, unique: true }, // e.g. "clozer:FV-123"
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    purpose: { type: String },
    listingId: { type: String },
    assetType: { type: String },
  },
  { timestamps: true },
)

const ConsumedPayment = mongoose.model('ConsumedPayment', consumedPaymentSchema)
export default ConsumedPayment
