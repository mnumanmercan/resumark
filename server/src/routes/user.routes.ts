import { Router } from 'express'
import { DeleteAccountSchema } from '@resumark/shared'
import { authenticate } from '../middleware/authenticate.js'
import { requirePlan } from '../middleware/authorize.js'
import { validate } from '../middleware/validate.js'
import { accountDeleteLimiter, apiReadLimiter, apiWriteLimiter } from '../middleware/rateLimiter.js'
import {
  getMe,
  updateMe,
  deleteMe,
  uploadAvatar,
  deleteAvatar,
} from '../controllers/user.controller.js'

const router = Router()

router.use(authenticate)

router.get('/me', apiReadLimiter, getMe)
router.patch('/me', apiWriteLimiter, updateMe)
// Irreversible + password-verifying: strict limiter, and the body must carry
// the current password (checked in userService.deleteAccount).
router.delete('/me', accountDeleteLimiter, validate(DeleteAccountSchema), deleteMe)
router.post('/me/avatar', requirePlan('PRO'), uploadAvatar)
router.delete('/me/avatar', requirePlan('PRO'), deleteAvatar)

export default router
