import express from 'express'
import {
  createRequest,
  getRequests,
  updateRequest,
  getRequestById,
} from '../controller/transactionCtrl.js'
import { authMiddleware } from '../middlewares/authMiddleware.js'
import { adminOnly } from '../middlewares/adminOnly.js'

const router = express.Router()

// Logged-in user records their own payment; the owner is set from the token.
router.post('/', authMiddleware, createRequest)

// Admins see every transaction; other users see only their own.
router.get('/', authMiddleware, getRequests)

// Owner or admin only.
router.get('/transaction/:id', authMiddleware, getRequestById)

// Changing a transaction (status, amounts, provider data) is admin-only.
router.put('/transaction/:id', ...adminOnly, updateRequest)

export default router
